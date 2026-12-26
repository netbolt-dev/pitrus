import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, PLATFORM_KEY, portOf } from "./settings.ts";
import {
  chooseFiveMinutesAgo,
  codesOf,
  confirmProtection,
  createFirstAccount,
  finishRescueFile,
  giveFile,
  newRescueFile,
  saveVisitPlatform,
  saveVisitStorage,
  skipAlerts,
  totpCode,
} from "./steps.ts";
import { expectShown } from "./shown.ts";

// Losing every way in but the rescue file (docs/adr/0057), against the development entry of the server: the file signs
// in again, a new way in is made, and the backups, the agents and the databases are at hand as before. Then the same
// with a password and its TOTP, which sign in again afterwards.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr, es };
const PASSWORD = "correct horse battery staple";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
let device: Awaited<ReturnType<typeof addAuthenticator>>;
/** The rescue file in use, and the key of the TOTP once there is one. */
let file = "";
let secret = "";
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
  device = await addAuthenticator(page, { prf: true });
});

test.afterAll(async () => {
  await ada.close();
});

function open(link: string): Promise<void> {
  return page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: link, exact: true }).click();
}

/** The procedure on the page ends, nobody touching it. */
async function finishesAlone(): Promise<void> {
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 40_000 });
}

async function protect(database: string): Promise<void> {
  await open(m.nav.databases);
  await page
    .getByTestId("platform-databases")
    .locator(`[data-platform-database="${database}"]`)
    .getByRole("link", { name: m.databases.protect })
    .click();
  await confirmProtection(page, m);
  await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible({ timeout: 40_000 });
  await finishesAlone();
}

/** The phone and its passkeys are lost, and the browser with them: nothing is left but the file. */
async function loseEverything(): Promise<void> {
  await device.forgetPasskeys();
  await ada.clearCookies();
  await page.goto("/sign-in");
  await page.evaluate(`new Promise((resolve) => {
    const deleting = indexedDB.deleteDatabase("pitrus");
    deleting.onsuccess = deleting.onerror = deleting.onblocked = () => resolve();
  })`);
  await page.reload();
}

/** From the sign-in to the choice of a new way in, with a file. */
async function comeBackWith(text: string): Promise<void> {
  await page.getByRole("link", { name: m.signIn.lost }).click();
  await page.getByRole("link", { name: m.lost.useFile }).click();
  await giveFile(page, m.recover.file.name, text);
  await page.getByRole("button", { name: m.recover.file.submit }).click();
}

test("protects a database, its rescue file kept", async () => {
  test.setTimeout(120_000);
  await createFirstAccount(page, m);
  await saveVisitStorage(page, m);
  await saveVisitPlatform(page, m);
  file = (await finishRescueFile(page, m)).text;
  await skipAlerts(page, m);
  await protect("orders");
});

test("says what each loss needs, and refuses a file that opens nothing here", async () => {
  await loseEverything();
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("alert")).toHaveText(m.errors.passkey_cancelled);
  await expectShown(page, m, "the sign-in, its passkey refused");

  await page.getByRole("link", { name: m.signIn.lost }).click();
  await expect(page.getByRole("heading", { name: m.lost.title })).toBeVisible();
  await expectShown(page, m, "what was lost");
  await page.getByRole("link", { name: m.lost.useFile }).click();
  await expect(page.getByRole("heading", { name: m.recover.file.title })).toBeVisible();
  await expectShown(page, m, "the rescue file asked for");

  const submit = page.getByRole("button", { name: m.recover.file.submit });
  await expect(submit).toBeDisabled();
  await giveFile(page, m.recover.file.name, "A shopping list.");
  await submit.click();
  await expect(page.getByText(m.errors.not_a_rescue_file)).toBeVisible();
  // The file of another Pitrus: its codes do not sign in here, and the page says where it comes from.
  const origin = new URL(page.url()).origin;
  const elsewhere = file
    .replaceAll(origin, "https://pitrus.example.invalid")
    .replaceAll(/\b[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}\b/gu, "AAAA-BBBB-CCCC-DDDD");
  await giveFile(page, m.recover.file.name, elsewhere);
  await submit.click();
  await expect(page.getByText(m.recover.file.refused)).toBeVisible();
  await expect(page.getByTestId("other-pitrus")).toContainText("https://pitrus.example.invalid");
  await expectShown(page, m, "the rescue file, refused");
  await page.goto("/sign-in");
});

test("comes back with its file and a new passkey, then removes the lost one once the new one has answered", async () => {
  await comeBackWith(file);
  await expect(page.getByRole("heading", { name: m.recover.way.title })).toBeVisible();
  await expect(page.getByText(m.recover.way.backupsText)).toBeVisible();
  await expect(page.getByTestId("give-file")).toHaveCount(0);
  await expectShown(page, m, "the new way in");

  await page.getByRole("button", { name: m.compare.open }).click();
  await expect(page.getByTestId("compare-ways")).toBeVisible();
  await expectShown(page, m, "the three ways compared");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await expect(page.getByRole("heading", { name: m.recover.done.title })).toBeVisible();
  await expect(page.getByText(m.recover.done.lead)).toBeVisible();
  await expect(page.getByTestId("platform-key-left")).toBeVisible();
  await expect(page.getByTestId("former-way")).toHaveCount(1);
  await expectShown(page, m, "the end of the way back");
  await page.getByTestId("former-way").getByRole("button", { name: m.recover.done.remove }).click();
  await expect(page.getByTestId("former-way")).toHaveCount(0);
});

test("protects and restores again, once the key of the platform is given again", async () => {
  test.setTimeout(180_000);
  await page.getByTestId("platform-key-left").getByRole("link").click();
  const access = page.locator("#access");
  await access.getByLabel(format(m.settings.keyLabel, { platform: "Dokploy" }), { exact: true }).fill(PLATFORM_KEY);
  await access.getByRole("button", { name: m.settings.sealKey }).click();
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);

  await open(m.nav.databases);
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await chooseFiveMinutesAgo(page, m);
  await page.getByRole("dialog").getByTestId("restore-confirm").click();
  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await finishesAlone();
  await protect("billing");
});

test("a new file replaces the first one, whose codes no longer sign in", async () => {
  await page.getByTestId("account-link").click();
  await expect(page.getByTestId("own-ways")).toContainText(m.visit.account.passkey);
  const made = await newRescueFile(page, m);
  expect(made.name).toMatch(/^pitrus-rescue-localhost-[0-9a-f]{8}\.txt$/u);
  expect(codesOf(made.text)).toHaveLength(10);
  await loseEverything();
  await comeBackWith(file);
  await expect(page.getByText(m.recover.file.refused)).toBeVisible();
  // Made for this Pitrus: nothing about another one.
  await expect(page.getByTestId("other-pitrus")).toHaveCount(0);
  file = made.text;
  await page.goto("/sign-in");
});

test("comes back with a password and its TOTP, which then sign in", async () => {
  await comeBackWith(file);
  await page.getByRole("radio", { name: m.visit.account.totp }).check();
  await page.getByLabel(m.visit.account.passwordLabel, { exact: true }).fill(PASSWORD);
  await page.getByLabel(m.visit.account.again, { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: m.visit.account.setUpTotp }).click();
  secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await expectShown(page, m, "the TOTP of the way back");
  await page.getByLabel(m.visit.totp.code).fill(totpCode(secret));
  await page.getByTestId("new-totp").getByRole("button", { name: m.visit.continue }).click();
  await expect(page.getByRole("heading", { name: m.recover.done.title })).toBeVisible();
  await expect(page.getByText(m.recover.done.signInTotp)).toBeVisible();
  await expect(page.getByTestId("former-way")).toHaveCount(1);
  await page.getByRole("link", { name: m.recover.done.enter }).click();
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();

  await ada.clearCookies();
  await page.goto("/sign-in");
  const form = page.getByTestId("password-sign-in");
  await form.getByLabel(m.signIn.name, { exact: true }).fill("ada lovelace");
  await form.getByLabel(m.signIn.password, { exact: true }).fill(`${PASSWORD}!`);
  await form.getByRole("button", { name: m.signIn.submit }).click();
  await expect(page.getByText(m.errors.password_refused)).toBeVisible();
  await expectShown(page, m, "the sign-in, its password refused");
  await form.getByLabel(m.signIn.password, { exact: true }).fill(PASSWORD);
  await form.getByRole("button", { name: m.signIn.submit }).click();
  await expect(page.getByRole("heading", { name: m.signIn.codeTitle })).toBeVisible();
  await expectShown(page, m, "the code of the sign-in");
  const code = page.getByTestId("totp-sign-in");
  await code.getByLabel(m.signIn.code, { exact: true }).fill("000000");
  await code.getByRole("button", { name: m.signIn.submit }).click();
  await expect(page.getByText(m.errors.totp_refused)).toBeVisible();
  await code.getByLabel(m.signIn.code, { exact: true }).fill(totpCode(secret, 1));
  await code.getByRole("button", { name: m.signIn.submit }).click();
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
});

test("never sent the password, nor the key of the file", () => {
  expect(sent.length).toBeGreaterThan(20);
  const [key = ""] = /^AGE-SECRET-KEY-\S+$/mu.exec(file) ?? [];
  expect(key).not.toBe("");
  for (const { path, body } of sent) {
    expect(body, path).not.toContain(PASSWORD);
    expect(body, path).not.toContain(key);
  }
  expect(problems).toEqual([]);
});
