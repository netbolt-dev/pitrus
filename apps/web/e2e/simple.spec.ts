import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, PLATFORM_KEY, portOf } from "./settings.ts";
import {
  chooseFiveMinutesAgo,
  chooseInRowMenu,
  confirmProtection,
  createFirstAccount,
  finishRescueFile,
} from "./steps.ts";

// The simple level (docs/adr/0054), against the development entry of the server (apps/server/src/e2e.ts): the journeys
// Pitrus was made for, with the number of times each asks for the passkey. A browser signed in protects and restores
// without one; the gestures that lose data, or change the keys, always take one; a cookie copied elsewhere opens
// nothing; and what this browser remembers goes with the session.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };
const PANEL = "https://panel.example.invalid";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
/** How often the browser asked for the passkey since it was last looked at. */
let asked = 0;
const problems: string[] = [];
const sent: { path: string; body: string }[] = [];

/** How often the person was asked for their passkey during the action. */
async function passkeysOf(action: () => Promise<void>): Promise<number> {
  asked = 0;
  await action();
  return asked;
}

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  ada = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
    acceptDownloads: true,
  });
  await ada.exposeFunction("passkeyAsked", () => {
    asked += 1;
  });
  await ada.addInitScript(`
    for (const name of ["create", "get"]) {
      const ask = navigator.credentials[name].bind(navigator.credentials);
      navigator.credentials[name] = async (options) => {
        await window.passkeyAsked();
        return ask(options);
      };
    }
  `);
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

function open(link: string): Promise<void> {
  return page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: link, exact: true }).click();
}

/** The procedure on the page ends, nobody touching it: it looks for its agent by itself, every 15 seconds. */
async function finishesAlone(): Promise<void> {
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 40_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
}

/** Restores `orders` to five minutes ago: its minute, then its confirmation. */
async function restore(): Promise<void> {
  await open(m.nav.databases);
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await chooseFiveMinutesAgo(page, m);
  await expect(page.getByRole("dialog")).toContainText(m.restoreDatabase.confirmIntro);
  await page.getByRole("dialog").getByTestId("restore-confirm").click();
  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await finishesAlone();
}

/** What this browser keeps of the keys. */
function vault(): Promise<string[]> {
  return page.evaluate<string[]>(`new Promise((resolve, reject) => {
    const opening = indexedDB.open("pitrus");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      if (!database.objectStoreNames.contains("vault")) { database.close(); resolve([]); return; }
      const reading = database.transaction("vault").objectStore("vault").getAllKeys();
      reading.onsuccess = () => { database.close(); resolve(reading.result); };
      reading.onerror = () => reject(reading.error);
    };
  })`);
}

test("installs with three passkeys, all the settings saved at once", async () => {
  const passkeys = await passkeysOf(async () => {
    await createFirstAccount(page, m);
    await finishRescueFile(page, m);
    // The advised level is chosen, and what it means is said before the choice is saved.
    await expect(page.getByLabel(m.keyOpening.simple)).toBeChecked();
    await expect(page.getByLabel(m.keyOpening.untilSignOut)).toBeChecked();
    await expect(page.getByTestId("key-opening-price")).toHaveText(m.keyOpening.simpleRisk);
    await expectAccessible(page);
    await page.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" })).fill(PANEL);
    await page.getByLabel(m.settings.keyTitle).fill(PLATFORM_KEY);
    await page.getByLabel(m.settings.endpoint, { exact: true }).fill("https://storage.example.invalid");
    await page.getByLabel(m.settings.region, { exact: true }).fill("test-region");
    await page.getByLabel(m.settings.bucket, { exact: true }).fill("test-bucket");
    await page.getByLabel(m.settings.accessKeyId, { exact: true }).fill("e2e-access-key-id");
    await page.getByLabel(m.settings.secretAccessKey).fill("e2e-storage-secret-0123456789");
    await page.getByRole("button", { name: m.firstSettings.submit }).click();
    await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  });
  expect(passkeys).toBeLessThanOrEqual(3);
  // The platform's key is sealed: only the hand-over for a procedure carries it, never the settings.
  for (const { path, body } of sent) {
    if (!path.endsWith("/platform-key/handover")) expect(body, path).not.toContain(PLATFORM_KEY);
    expect(body, path).not.toMatch(/AGE-SECRET-KEY/iu);
  }
});

test("protects a database without a passkey, the agent first, nobody touching the page", async () => {
  test.setTimeout(120_000);
  const passkeys = await passkeysOf(async () => {
    await open(m.nav.databases);
    await page
      .getByTestId("platform-databases")
      .locator('[data-platform-database="orders"]')
      .getByRole("link", { name: m.databases.protect })
      .click();
    await confirmProtection(page, m);
    await expect(page.getByText(m.procedure.kindInstall, { exact: true })).toBeVisible();
    // The agent in place, the protection asked with it follows alone, and restarts the database as agreed.
    await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible({ timeout: 40_000 });
    await finishesAlone();
  });
  expect(passkeys).toBe(0);
});

test("restores to a minute without a passkey, once the minute is chosen", async () => {
  test.setTimeout(90_000);
  expect(await passkeysOf(restore)).toBe(0);
  await expect(page.getByTestId("restore-summary")).toBeVisible();
  await expectAccessible(page);
});

test("remembers the keys over a reload, and restores after a sign-in with its one passkey", async () => {
  test.setTimeout(120_000);
  await page.reload();
  expect(await vault()).toEqual(["current"]);
  await page.getByRole("button", { name: m.nav.lockAndSignOut }).click();
  await expect(page.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
  // Nothing is left of the keys in a browser signed out.
  expect(await vault()).toEqual([]);

  const passkeys = await passkeysOf(async () => {
    await page.getByRole("button", { name: m.signIn.passkey }).click();
    await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
    await restore();
  });
  expect(passkeys).toBe(1);
});

test("a session cookie copied to another browser opens no key and starts nothing", async ({ browser }, testInfo) => {
  const baseURL = `http://localhost:${String(portOf(testInfo.project.name))}`;
  const thief = await browser.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } });
  await thief.addCookies(await ada.cookies());
  const { request } = thief;
  // The cookie alone still reads what the screens show, as at the strict level.
  expect((await request.get("/api/databases")).status()).toBe(200);
  for (const attempt of [
    await request.post("/api/keys/reopen", { data: {} }),
    await request.post("/api/platform-key/handover", { data: { key: PLATFORM_KEY } }),
    await request.post("/api/restores", { data: {} }),
    await request.put("/api/settings/key-opening", { data: { level: "simple", duration: "until_sign_out" } }),
  ]) {
    expect(attempt.status(), attempt.url()).toBe(403);
    expect(await attempt.json(), attempt.url()).toEqual({ code: "browser_proof_required" });
  }
  await thief.close();
});

test("still asks for the passkey, and the name typed, before it discards a database", async () => {
  await open(m.nav.databases);
  const restored = page.getByTestId("restored-databases").locator("[data-restored]").first();
  const name = (await restored.getAttribute("data-restored")) ?? "";
  const passkeys = await passkeysOf(async () => {
    await chooseInRowMenu(page, m, "restored-databases", name, m.databases.discard);
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("textbox").fill(name);
    await dialog.getByRole("button", { name: m.databases.discardConfirm }).click();
    await expect(page.getByText(m.procedure.kindDiscard, { exact: true })).toBeVisible();
    await finishesAlone();
  });
  expect(passkeys).toBe(1);
});

test("keeps the same key for another address of the platform, and says what a change without it erases", async () => {
  await open(m.nav.settings);
  const access = page.locator("#access");
  const panel = access.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" }));
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);
  await panel.fill("https://other-panel.example.invalid");
  await expect(page.getByTestId("erases-key")).toHaveText(m.settings.erasesKeyAddress);
  await access.getByLabel(m.settings.keepSameKey).check();
  await expectAccessible(page);
  const passkeys = await passkeysOf(async () => {
    await access.getByRole("button", { name: m.settings.saveAccess }).click();
    await expect(access.getByText(m.settings.saved, { exact: true })).toBeVisible();
  });
  // Where the key goes is changed by a passkey only.
  expect(passkeys).toBe(1);
  await page.reload();
  await expect(panel).toHaveValue("https://other-panel.example.invalid");
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);
});

test("goes to the strict level, where the browser forgets the keys and each gesture asks again", async () => {
  test.setTimeout(90_000);
  const section = page.locator("#key-opening");
  await section.getByLabel(m.keyOpening.strict, { exact: true }).check();
  await expect(page.getByTestId("key-opening-price")).toHaveText(m.keyOpening.strictPrice);
  const passkeys = await passkeysOf(async () => {
    await section.getByRole("button", { name: m.keyOpening.save }).click();
    await expect(section.getByRole("status")).toHaveText(m.settings.saved);
  });
  expect(passkeys).toBe(1);
  expect(await vault()).toEqual([]);
  await expect(page.getByRole("button", { name: m.nav.signOut, exact: true })).toBeVisible();

  await open(m.nav.databases);
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await chooseFiveMinutesAgo(page, m);
  const restoring = await passkeysOf(async () => {
    await page.getByRole("dialog").getByTestId("restore-confirm").click();
    await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  });
  expect(restoring).toBe(1);
});

test("goes back to the simple level with one passkey, this browser remembering the keys at once", async () => {
  await open(m.nav.settings);
  const section = page.locator("#key-opening");
  await section.getByLabel(m.keyOpening.simple).check();
  await section.getByLabel(m.keyOpening.oneHour).check();
  const passkeys = await passkeysOf(async () => {
    await section.getByRole("button", { name: m.keyOpening.save }).click();
    await expect(section.getByRole("status")).toHaveText(m.settings.saved);
  });
  expect(passkeys).toBe(1);
  expect(await vault()).toEqual(["current"]);
  await expectAccessible(page);

  await open(m.nav.auditLog);
  const log = page.getByTestId("audit-log");
  await expect(log.locator('tr[data-action="key_opening_changed"]').first()).toContainText(
    m.audit.actions.keyOpeningSimple,
  );
  await expect(log).toContainText(m.audit.actions.keyOpeningStrict);
  await expect(log).toContainText(m.audit.actions.keysReopened);

  await open(m.nav.settings);
  await section.getByRole("button", { name: m.keyOpening.lockNow }).click();
  await expect(page.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
  expect(await vault()).toEqual([]);
  expect(problems).toEqual([]);
});
