import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, PLATFORM_KEY, portOf, SETUP_TOKEN } from "./settings.ts";
import { chooseInRowMenu, finishKeySetup, finishMasterKey } from "./steps.ts";

// The switchovers of a restored database (docs/adr/0037), against the development entry of the server
// (apps/server/src/e2e.ts): a fake platform, a bucket in memory, a fake agent. `orders` is protected with a sealed key,
// then restored to its latest minute. The restored database is copied back into it: a check that changes nothing,
// what it found, the warnings, the original's name typed, and the applications stopped then restarted by the person.
// Then the applications are pointed at it: the original abandoned and stopped, the copy protected as the working
// database, which is discarded at the end, the agent letting it go first.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
const problems: string[] = [];
const sent: { path: string; body: string }[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  ada = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
    acceptDownloads: true,
  });
  page = await ada.newPage();
  ada.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      sent.push({ path: `${request.method()} ${url.pathname}`, body: request.postData() ?? "" });
    }
  });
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

async function procedureReaches(state: string): Promise<void> {
  await expect(page.getByTestId("procedure-state")).toHaveText(state, { timeout: 15_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
}

/**
 * Takes the procedure to its end: says done each step the person is asked to do with the applications, and has the
 * procedure look again while it waits for the agent, which writes every half second. The actions said done, in order.
 */
async function goOnUntilFinished(): Promise<string[]> {
  const acted: string[] = [];
  await expect(async () => {
    const state = page.getByTestId("procedure-state");
    if ((await state.textContent()) === m.procedure.stateFinished) return;
    const act = page.getByTestId("act");
    if (await act.isVisible()) {
      const step = (await act.getAttribute("data-step")) ?? "";
      if (acted.at(-1) !== step) acted.push(step);
      await page.getByTestId("act-done").click({ timeout: 2000 });
    } else {
      await page.getByTestId("procedure-run").click({ timeout: 2000 });
    }
    await expect(state).toHaveText(m.procedure.stateFinished, { timeout: 1500 });
  }).toPass({ timeout: 45_000 });
  return acted;
}

/** Opens the switchover menu of the restored database, and chooses one. */
async function switchOver(item: string): Promise<void> {
  await page.getByTestId("restored-databases").getByTestId("switch-over").click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** The address the page reads a procedure at, and nothing below it. */
const PROCEDURE_READ = /\/api\/procedures\/[^/]+$/u;

/**
 * Reads the warnings, then types the original's name to confirm the switchover. With `slowReload`, the page's reading
 * of the procedure after the confirmation is held: until it answers, the page stays busy and offers no second
 * confirmation.
 */
async function confirmByName(confirmLabel: string, slowReload = false): Promise<void> {
  await page.getByTestId("switchover-confirm").click();
  const dialog = page.getByRole("alertdialog");
  const confirm = dialog.getByRole("button", { name: confirmLabel, exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox").fill("orders");
  await expectAccessible(page);
  let release = (): void => undefined;
  let held = false;
  if (slowReload) {
    const reloaded = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(PROCEDURE_READ, async (route) => {
      if (route.request().method() === "GET") {
        held = true;
        await reloaded;
      }
      await route.fallback();
    });
  }
  await confirm.click();
  if (slowReload) {
    await expect.poll(() => held).toBe(true);
    await expect(confirm).toBeDisabled();
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("switchover-confirm")).toBeDisabled();
    release();
    await page.unroute(PROCEDURE_READ);
  }
  await expect(dialog).toHaveCount(0);
}

test("protects `orders` with a sealed key, then restores it to its latest minute", async () => {
  test.setTimeout(120_000);
  await page.goto("/setup");
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.setup.submit }).click();
  await page.getByLabel(m.recoveryCodes.confirm).check();
  await page.getByRole("button", { name: m.recoveryCodes.continue }).click();
  await finishKeySetup(page, m);
  await finishMasterKey(page, m);

  await page.goto("/settings");
  await page.getByLabel(m.settings.endpoint, { exact: true }).fill("https://storage.example.invalid");
  await page.getByLabel(m.settings.region, { exact: true }).fill("test-region");
  await page.getByLabel(m.settings.bucket, { exact: true }).fill("test-bucket");
  await page.getByLabel(m.settings.prefix, { exact: true }).fill("pitrus-e2e");
  await page.getByLabel(m.settings.accessKeyId, { exact: true }).fill("e2e-access-key-id");
  await page.getByLabel(m.settings.secretAccessKey).fill("e2e-storage-secret-0123456789");
  await page.getByLabel(m.settings.retentionLifecycle).check();
  await page.getByRole("button", { name: m.settings.saveStorage }).click();
  await expect(page.locator("#storage").getByRole("status")).toHaveText(m.settings.saved);
  const access = page.locator("#access");
  await access.getByLabel(m.settings.modeSealed).check();
  await access.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" })).fill("https://panel.example.invalid");
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await access.getByLabel(m.settings.keyLabel).fill(PLATFORM_KEY);
  await access.getByRole("button", { name: m.settings.sealKey }).click();
  await access.getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  await expect(page.getByTestId("platform-key-held")).not.toHaveText(m.settings.notHeld);

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="orders"]')
    .getByRole("link", { name: m.databases.protect })
    .click();
  await page.getByRole("button", { name: m.protect.install }).click();
  await page.getByTestId("procedure-run").click();
  await goOnUntilFinished();
  await page.getByRole("link", { name: m.procedure.next }).click();
  await expect(page.getByLabel(m.protect.version)).toHaveValue("1");
  await page.getByRole("button", { name: m.protect.submit }).click();
  await page.getByTestId("procedure-run").click();
  await page.getByLabel(m.procedure.agree).check();
  await page.getByTestId("procedure-run").click();
  await goOnUntilFinished();

  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await page.getByTestId("restore-submit").click();
  await page.getByRole("dialog").getByTestId("restore-confirm").click();
  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateFinished);
});

test("checks the copy back, which changes nothing, and shows what it found", async () => {
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(
    page.getByTestId("restored-databases").getByText(m.databases.stateRestored, { exact: true }),
  ).toBeVisible();
  await switchOver(m.switchover.copyBack);

  await expect(page.getByText(m.procedure.kindCopyBackCheck, { exact: true })).toBeVisible();
  // The check asks for no passkey: it changes nothing, and does not take the agent's turn.
  expect(sent.filter((request) => request.path.endsWith("/copy-back-check"))).toHaveLength(1);
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateFinished);
  const found = page.getByTestId("copy-back-check");
  await expect(found).toContainText("shop");
  // One object: the singular, never "1 objects".
  await expect(found).toContainText(m.switchover.checkRemovedOne);
  await expect(page.getByTestId("copy-back-refused")).toHaveCount(0);
  await expectAccessible(page);
});

test("copies back once the warnings are read and the original's name typed", async () => {
  await page.getByTestId("copy-back").click();
  await expect(page.getByText(m.procedure.kindCopyBack, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateReady);
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateUnconfirmed);

  // Nothing ran yet: the warnings come first, in the words of the interface, with what the check found.
  const warnings = page.getByTestId("switchover-warnings");
  for (const kind of ["later-writes-lost", "writes-during-check-lost", "objects-removed", "copy-back-size"]) {
    await expect(warnings.locator(`[data-bullet="${kind}"]`)).toHaveCount(1);
  }
  await expect(warnings.locator('[data-bullet="objects-removed"]')).toContainText("public.audit_2027");
  await expect(warnings.locator('[data-bullet="later-writes-lost"]')).toContainText("orders");
  await expectAccessible(page);

  await confirmByName(m.switchover.confirmCopyBack, true);
  // The applications are the person's: stopped before the copy, restarted after it, in every mode.
  expect(await goOnUntilFinished()).toEqual(["stop-applications", "restart-applications"]);
  await expect(page.getByText(m.switchover.copyBackDone)).toBeVisible();
  // The name typed went to the server once, with a fresh passkey confirmation.
  expect(sent.filter((request) => request.path.endsWith("/confirmation")).map((request) => request.body)).toEqual([
    '{"confirmation":"orders"}',
  ]);

  // The restored database stays, and can be copied back again or pointed at.
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(
    page.getByTestId("restored-databases").getByText(m.databases.stateRestored, { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("databases").getByText(m.databases.stateProtected, { exact: true })).toBeVisible();
});

test("points the applications at the restored database, the original stopped", async () => {
  const name =
    (await page.getByTestId("restored-databases").locator("[data-restored]").getAttribute("data-restored")) ?? "";
  await switchOver(m.switchover.repoint);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: format(m.switchover.repointTitle, { name }) })).toBeVisible();
  await expect(dialog.getByLabel(format(m.switchover.stopOriginal, { name: "orders" }))).toBeChecked();
  await expectAccessible(page);
  await dialog.getByTestId("repoint").click();

  await expect(page.getByText(m.procedure.kindRepoint, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateUnconfirmed);
  const warnings = page.getByTestId("switchover-warnings");
  for (const kind of ["original-abandoned", "original-stopped", "kept-off-for-good", "first-backup-pending"]) {
    await expect(warnings.locator(`[data-bullet="${kind}"]`)).toHaveCount(1);
  }
  await expectAccessible(page);

  await confirmByName(m.switchover.confirmRepoint);
  expect(await goOnUntilFinished()).toEqual(["stop-applications", "repoint-applications"]);
  await expect(page.getByText(format(m.switchover.repointDone, { database: "orders" }))).toBeVisible();

  // The original is abandoned, its backups kept; the copy is protected, as the working database.
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  const protectedRows = page.getByTestId("databases").locator("[data-database]");
  await expect(protectedRows).toHaveCount(2);
  await expect(page.getByTestId("databases").getByText(m.databases.stateAbandoned, { exact: true })).toBeVisible();
  await expect(page.getByTestId("databases").getByText(m.databases.stateProtected, { exact: true })).toBeVisible();
  await expect(
    page.getByTestId("restored-databases").getByText(m.databases.stateWorking, { exact: true }),
  ).toBeVisible();
  await expectAccessible(page);
});

test("discards the working database, the agent letting it go first", async () => {
  const restored = page.getByTestId("restored-databases").locator("[data-restored]");
  const name = (await restored.getAttribute("data-restored")) ?? "";
  await chooseInRowMenu(page, m, "restored-databases", name, m.databases.discard);
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText(m.databases.discardWorkingIntro)).toBeVisible();
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: m.databases.discardConfirm }).click();

  await expect(page.getByText(m.procedure.kindDiscard, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await goOnUntilFinished();
  await expect(page.getByText(m.procedure.discardDone)).toBeVisible();
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(page.getByTestId("restored-databases")).toHaveCount(0);
  await expect(page.getByTestId("databases").getByText(m.databases.stateAbandoned, { exact: true })).toHaveCount(2);
  expect(problems).toEqual([]);
});
