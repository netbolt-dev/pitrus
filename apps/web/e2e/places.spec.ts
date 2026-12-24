import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { type BrowserContext, expect, type Locator, type Page, type Request, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, PLATFORM_KEY, portOf } from "./settings.ts";
import { chooseFiveMinutesAgo, chooseInRowMenu, createFirstAccount, finishRescueFile } from "./steps.ts";

// Two databases of the same name in two projects of the platform (docs/adr/0055), against the development entry of the
// server (apps/server/src/e2e.ts, PITRUS_E2E_SCENE=same-names): each list, each confirmation and each procedure says
// where the database is; one protected before Pitrus kept its place gets it, and one whose project was renamed too. Then
// one of the two is renamed from its row (docs/adr/0056), at each level of the opening of the keys.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };
const SHOP = "Shop / production";
const BLOG = "Blog / production";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
let toolData: string;
const problems: string[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  toolData = fileURLToPath(new URL(`.data/${testInfo.project.name}/pitrus.sqlite`, import.meta.url));
  ada = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
    acceptDownloads: true,
  });
  page = await ada.newPage();
  page.on("console", (message) => {
    if (message.type() === "error" && !/status of 40[0139]|status of 429/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await addAuthenticator(page, { prf: true });
});

test.afterAll(async () => {
  await ada.close();
});

function open(link: string): Promise<void> {
  return page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: link, exact: true }).click();
}

/** The places kept in the tool data, changed as an older version of Pitrus, or a project renamed since, left them. */
function keepPlaces(place: string | null): void {
  const database = new DatabaseSync(toolData, { timeout: 5000 });
  database.prepare("UPDATE protected_databases SET place = ?").run(place);
  database.close();
}

/** The row of a database in a list, by its place. */
function row(list: string, place: string): Locator {
  return page.getByTestId(list).getByRole("row").filter({ hasText: place });
}

/** The places a list shows, in order. */
function placesOf(list: string): Locator {
  return page.getByTestId(list).getByTestId("place");
}

/** The database shown at a place, by its name in bold. */
async function namedAt(place: string): Promise<string | null> {
  return row("databases", place).locator("strong").textContent();
}

/** Renames a database from its row's menu, and waits until its row shows the new name. */
async function rename(labelled: string, place: string, name: string): Promise<void> {
  await chooseInRowMenu(page, m, "databases", labelled, m.databases.rename);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("place")).toHaveText(place);
  await expect(dialog.getByTestId("rename")).toBeDisabled();
  await dialog.getByTestId("new-name").fill(name);
  await dialog.getByTestId("rename").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => namedAt(place)).toBe(name);
}

/** The passkeys asked for while something is done: each gives a confirmation or opens the keys. */
async function passkeysAsked(action: () => Promise<void>): Promise<number> {
  let asked = 0;
  const count = (request: Request) => {
    if (/\/api\/keys\/(?:unlock\/verify|confirm)$/u.test(request.url())) asked++;
  };
  page.on("request", count);
  await action();
  page.off("request", count);
  return asked;
}

async function finishesAlone(): Promise<void> {
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 40_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
}

test("protects both, each step saying which one, and how long the agent takes to answer", async () => {
  test.setTimeout(180_000);
  await createFirstAccount(page, m);
  await finishRescueFile(page, m);
  await page.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" })).fill("https://panel.example.invalid");
  await page.getByLabel(m.settings.keyTitle).fill(PLATFORM_KEY);
  await page.getByLabel(m.settings.endpoint, { exact: true }).fill("https://storage.example.invalid");
  await page.getByLabel(m.settings.region, { exact: true }).fill("test-region");
  await page.getByLabel(m.settings.bucket, { exact: true }).fill("test-bucket");
  await page.getByLabel(m.settings.accessKeyId, { exact: true }).fill("e2e-access-key-id");
  await page.getByLabel(m.settings.secretAccessKey).fill("e2e-storage-secret-0123456789");
  await page.getByRole("button", { name: m.firstSettings.submit }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();

  for (const place of [SHOP, BLOG]) {
    await open(m.nav.databases);
    await row("platform-databases", place).getByRole("link", { name: m.databases.protect }).click();
    await page.getByRole("button", { name: m.protect.submit }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(place);
    await dialog.getByTestId("protect-confirm").click();
    await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible({ timeout: 40_000 });
    await expect(page.locator(".ui-subject-header").getByTestId("place")).toHaveText(place);
    // The agent writes once a minute: the page says how long to wait, rather than how often it looks.
    await expect(page.getByText(format(m.procedure.waitingHint, { platform: "Dokploy" }))).toBeVisible({
      timeout: 40_000,
    });
    await finishesAlone();
  }
});

test("tells them apart in the lists, and in the names of their menus", async () => {
  await open(m.nav.databases);
  await expect(placesOf("databases")).toHaveText([SHOP, BLOG]);
  await expect(page.getByTestId("place-unknown")).toBeHidden();
  for (const place of [SHOP, BLOG]) {
    await expect(
      page.getByRole("button", { name: format(m.databases.more, { name: `database (${place})` }), exact: true }),
    ).toBeVisible();
  }
  await expectAccessible(page);
  await open(m.nav.overview);
  await page.getByRole("button", { name: m.monitoring.checkNow }).click();
  await expect(page.locator(".databases").getByTestId("place")).toHaveText([SHOP, BLOG], { timeout: 20_000 });
  await open(m.nav.agents);
  await page.locator(".count").hover();
  await expect(page.getByRole("tooltip")).toContainText(`database (${SHOP}), database (${BLOG})`);
});

test("says which one a restore starts from, up to the restored database", async () => {
  test.setTimeout(90_000);
  await open(m.nav.databases);
  await row("databases", BLOG).getByRole("link", { name: m.databases.restore }).click();
  await expect(page.locator(".ui-page-header").getByTestId("place")).toHaveText(BLOG);
  await chooseFiveMinutesAgo(page, m);
  await expect(page.getByRole("dialog").getByTestId("place")).toHaveText(BLOG);
  await expectAccessible(page);
  await page.getByRole("dialog").getByTestId("restore-confirm").click();
  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await expect(page.locator(".ui-subject-header").getByTestId("place")).toHaveText(BLOG);
  await finishesAlone();
  await expect(page.getByTestId("restored-card").getByTestId("place")).toHaveText(BLOG);
  await open(m.nav.databases);
  await expect(placesOf("restored-databases")).toHaveText([BLOG]);
});

test("says it before a gesture that stops or deletes something", async () => {
  await open(m.nav.databases);
  await chooseInRowMenu(page, m, "databases", `database (${SHOP})`, m.databases.deactivate);
  await expect(page.getByRole("dialog").getByTestId("place")).toHaveText(SHOP);
  await page.getByRole("dialog").getByRole("button", { name: m.kit.cancel }).click();

  const copy = page.getByTestId("restored-databases").locator("[data-restored]");
  const name = (await copy.getAttribute("data-restored")) ?? "";
  await chooseInRowMenu(page, m, "restored-databases", name, m.databases.discard);
  await expect(page.getByRole("alertdialog").getByTestId("place")).toHaveText(BLOG);
  await page.getByRole("alertdialog").getByRole("button", { name: m.kit.cancel }).click();

  await copy.getByTestId("switch-over").click();
  await page.getByRole("menuitem", { name: new RegExp(`^${m.switchover.repoint}…?$`, "u") }).click();
  await expect(page.getByRole("dialog").getByTestId("place")).toHaveText(BLOG);
  await page.getByRole("dialog").getByRole("button", { name: m.kit.cancel }).click();
});

test("reads the place of databases protected before Pitrus kept it, and follows a project renamed", async () => {
  for (const kept of [null, JSON.stringify(["Renamed since", "production"])]) {
    keepPlaces(kept);
    await page.reload();
    // This browser opens the platform's key by itself: the list is right without a gesture.
    await expect(placesOf("databases")).toHaveText([SHOP, BLOG]);
    await expect(placesOf("restored-databases")).toHaveText([BLOG]);
  }
});

test("renames one from its row, on the platform too, without a passkey", async () => {
  expect(await passkeysAsked(() => rename(`database (${SHOP})`, SHOP, "shop-orders"))).toBe(0);
  // No longer another of its name: the place is not needed in the names of the menus.
  for (const name of ["shop-orders", "database"]) {
    await expect(page.getByRole("button", { name: format(m.databases.more, { name }), exact: true })).toBeVisible();
  }
  // The list is read again from the platform, which has the new name too.
  await page.reload();
  await expect.poll(() => namedAt(SHOP)).toBe("shop-orders");
  expect(await namedAt(BLOG)).toBe("database");

  await chooseInRowMenu(page, m, "databases", "shop-orders", m.databases.rename);
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("new-name").fill("pitrus-restore-orders");
  await dialog.getByTestId("new-name").press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(m.errors.name_reserved);
  await expectAccessible(page);
  await dialog.getByRole("button", { name: m.kit.cancel }).click();

  await open(m.nav.auditLog);
  await expect(
    page.getByText(format(m.audit.actions.databaseRenamed, { from: "database", to: "shop-orders" })),
  ).toBeVisible();
  await open(m.nav.databases);
  await rename("shop-orders", SHOP, "database");
});

test("shows the internal names while the key of the platform is locked, and the places once it is open", async () => {
  await open(m.nav.settings);
  const section = page.locator("#key-opening");
  await section.getByLabel(m.keyOpening.strict, { exact: true }).check();
  await section.getByRole("button", { name: m.keyOpening.save }).click();
  await expect(section.getByRole("status")).toHaveText(m.settings.saved);
  await page.getByRole("button", { name: m.nav.signOut, exact: true }).click();
  keepPlaces(null);
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();

  await open(m.nav.databases);
  const note = page.getByTestId("place-unknown");
  await expect(note).toContainText(format(m.databases.placeUnknown, { platform: "Dokploy" }));
  await expect(note).toContainText(format(m.databases.placeUnknownKey, { platform: "Dokploy" }));
  const names = await placesOf("databases").allTextContents();
  expect(new Set(names).size).toBe(2);
  expect(names.join()).not.toMatch(/Shop|Blog/u);
  await expectAccessible(page);

  await page.getByTestId("open-platform-key").click();
  await expect(placesOf("databases")).toHaveText([SHOP, BLOG]);
  await expect(note).toBeHidden();
});

test("renames one at the strict level with one passkey, which opens the key of the platform too", async () => {
  await page.getByRole("button", { name: m.nav.signOut, exact: true }).click();
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  await open(m.nav.databases);
  await expect(page.getByTestId("open-platform-key")).toBeVisible();
  expect(await passkeysAsked(() => rename(`database (${SHOP})`, SHOP, "shop-orders"))).toBe(1);
  await expect(page.getByTestId("open-platform-key")).toBeHidden();
  await rename("shop-orders", SHOP, "database");
});

test("tells them apart on a phone, down to the confirmation of a restore", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const rows = page.getByTestId("databases").getByRole("button");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(SHOP);
  await expect(rows.nth(1)).toContainText(BLOG);
  await expect(page.getByTestId("restored-databases").getByRole("button")).toContainText(BLOG);
  await rows.nth(1).click();
  await expect(page.getByRole("dialog").getByTestId("place")).toHaveText(BLOG);
  await page.getByRole("dialog").getByRole("link", { name: m.databases.restore }).click();
  await expect(page.locator(".ui-page-header").getByTestId("place")).toHaveText(BLOG);
  await chooseFiveMinutesAgo(page, m);
  await expect(page.getByRole("dialog").getByTestId("place")).toHaveText(BLOG);
  await expectAccessible(page);
  expect(problems).toEqual([]);
});
