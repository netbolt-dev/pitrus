import { createHmac } from "node:crypto";

import { expect, type Locator, type Page } from "@playwright/test";

import type { Messages } from "../src/i18n/messages.ts";
import { PLATFORM_KEY, SETUP_TOKEN } from "./settings.ts";

// Steps that several suites go through: those of the first visit (docs/adr/0057), and the passphrase an unlock asks
// for.

/** What the suites save on the first visit: addresses that exist nowhere, tried by the development entry alone. */
export const STORAGE = {
  endpoint: "https://storage.example.invalid",
  region: "test-region",
  bucket: "test-bucket",
  prefix: "pitrus-e2e",
  accessKeyId: "e2e-access-key-id",
  secretAccessKey: "e2e-storage-secret-0123456789",
};
export const PANEL = "https://panel.example.invalid";
const PLATFORM = "Dokploy";

function withPlatform(text: string): string {
  return text.replace("{platform}", PLATFORM);
}

/** The first account, whose passkey must open keys: made with the setup token, it leads to the storage. */
export async function createFirstAccount(page: Page, m: Messages): Promise<void> {
  await page.goto("/setup");
  await page.getByRole("link", { name: m.visit.welcome.start }).click();
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await expect(page.getByRole("heading", { name: m.visit.storage.title })).toBeVisible();
}

/** The second step: the storage, tried then saved. Leads to the platform. */
export async function saveVisitStorage(page: Page, m: Messages, changes: Partial<typeof STORAGE> = {}): Promise<void> {
  const storage = { ...STORAGE, ...changes };
  await expect(page.getByRole("heading", { name: m.visit.storage.title })).toBeVisible();
  await page.getByLabel(m.visit.storage.endpoint).fill(storage.endpoint);
  await page.getByLabel(m.visit.storage.bucket).fill(storage.bucket);
  await page.getByLabel(m.visit.storage.accessKeyId).fill(storage.accessKeyId);
  await page.getByLabel(m.visit.storage.secretAccessKey, { exact: true }).fill(storage.secretAccessKey);
  const region = page.getByLabel(m.settings.region, { exact: true });
  if (!(await region.isVisible())) await page.getByRole("button", { name: m.visit.storage.advanced }).click();
  await region.fill(storage.region);
  await page.getByLabel(m.visit.storage.prefix).fill(storage.prefix);
  await page.getByRole("button", { name: m.visit.check }).click();
  await expect(page.getByRole("heading", { name: withPlatform(m.visit.platform.title) })).toBeVisible();
}

/** How Pitrus acts on the platform, in the third step. */
export type Access = "sealed" | "disposable" | "manual";

/** The third step: how Pitrus acts on the platform, its key tried when it is given. Leads to the rescue file. */
export async function saveVisitPlatform(page: Page, m: Messages, access: Access = "sealed"): Promise<void> {
  await expect(page.getByRole("heading", { name: withPlatform(m.visit.platform.title) })).toBeVisible();
  await page.getByRole("radio", { name: m.visit.platform[access] }).check();
  if (access !== "manual") {
    await page.getByLabel(withPlatform(m.visit.platform.address), { exact: true }).fill(PANEL);
  }
  if (access === "sealed") {
    await page.getByLabel(withPlatform(m.visit.platform.key), { exact: true }).fill(PLATFORM_KEY);
  }
  await page.getByRole("button", { name: access === "sealed" ? m.visit.check : m.visit.continue }).click();
  await expect(page.getByRole("heading", { name: m.visit.rescueFile.title })).toBeVisible();
}

export interface RescueFile {
  /** The whole text of the file, which stands for the master key wherever Pitrus asks for it. */
  readonly text: string;
  readonly recoveryCodes: string[];
}

/**
 * The six digits a TOTP application shows for a key (RFC 6238: SHA-1, 30 seconds); `ahead`: those of a later step, since
 * the server takes no code twice, and takes the next one early.
 */
export function totpCode(secret: string, ahead = 0): string {
  const bits = Array.from(secret.replace(/[\s=]/gu, ""))
    .map((letter) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(letter).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/gu) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const digest = createHmac("sha1", key).update(step).digest();
  const offset = (digest.at(-1) ?? 0) & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Answers "Confirm it is you" with the password, and with its code when the account has a TOTP. */
export async function confirmWithPassword(page: Page, m: Messages, password: string, code?: string): Promise<void> {
  const window = page.getByTestId("confirm-window");
  await window.getByLabel(m.confirm.password, { exact: true }).fill(password);
  if (code !== undefined) await window.getByLabel(m.confirm.code).fill(code);
  await window.getByRole("button", { name: m.confirm.submit }).click();
}

/** The text of a file the page has downloaded by an action, and its name. */
export async function downloaded(
  page: Page,
  action: () => Promise<void>,
): Promise<{ readonly name: string; readonly text: string }> {
  const [download] = await Promise.all([page.waitForEvent("download"), action()]);
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) {
    chunks.push(chunk as Buffer);
  }
  return { name: download.suggestedFilename(), text: Buffer.concat(chunks).toString("utf8") };
}

/** The recovery codes a file holds. */
export function codesOf(text: string): string[] {
  return text.match(/\b[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}\b/gu) ?? [];
}

/** Downloads the rescue file, named with the short fingerprint of the master key, and reads it. */
export async function downloadRescueFile(page: Page, m: Messages, confirm?: () => Promise<void>): Promise<RescueFile> {
  const { name, text } = await downloaded(page, async () => {
    await page.getByRole("button", { name: m.visit.rescueFile.download }).click();
    await confirm?.();
  });
  expect(name).toMatch(/^pitrus-rescue-localhost-[0-9a-f]{8}\.txt$/u);
  return { text, recoveryCodes: codesOf(text) };
}

/**
 * The fourth step: the rescue file downloaded, then kept. Leads to the alerts. `confirm`: what the person answers when
 * the file replaces another.
 */
export async function finishRescueFile(page: Page, m: Messages, confirm?: () => Promise<void>): Promise<RescueFile> {
  await expect(page.getByRole("heading", { name: m.visit.rescueFile.title })).toBeVisible();
  const file = await downloadRescueFile(page, m, confirm);
  expect(file.recoveryCodes).toHaveLength(10);
  await page.getByLabel(m.rescueFile.confirm).check();
  await page.getByRole("button", { name: m.visit.continue }).click();
  await expect(page.getByRole("heading", { name: m.visit.alerts.title })).toBeVisible();
  return file;
}

/** The last step left for later, then the end of the visit, and the interface itself. */
export async function skipAlerts(page: Page, m: Messages): Promise<void> {
  await page.getByRole("link", { name: m.visit.alerts.skip }).click();
  await expect(page.getByRole("heading", { name: m.visit.done.title })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
}

/**
 * Has each gesture ask again (docs/adr/0054), which a new installation does not do. The suites of the gestures
 * themselves run at this level, where each asks for all it may ask.
 */
export async function goStrict(page: Page, m: Messages): Promise<void> {
  await page.goto("/settings/security");
  const section = page.locator("#key-opening");
  await section.getByLabel(m.keyOpening.strict, { exact: true }).check();
  await section.getByRole("button", { name: m.keyOpening.save }).click();
  await expect(section.getByRole("status")).toHaveText(m.settings.saved);
}

/** The whole first visit, its alerts left for later, then the strict level. */
export async function firstVisit(page: Page, m: Messages, access: Access = "sealed"): Promise<RescueFile> {
  await createFirstAccount(page, m);
  await saveVisitStorage(page, m);
  await saveVisitPlatform(page, m, access);
  const file = await finishRescueFile(page, m);
  await skipAlerts(page, m);
  await goStrict(page, m);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
  return file;
}

/** Hands the platform's key over from the settings, for the gestures that follow. */
export async function handKeyOver(page: Page, m: Messages): Promise<void> {
  await page.goto("/settings");
  await page.locator("#access").getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  await expect(page.getByTestId("platform-key-held")).not.toHaveText(m.settings.notHeld);
}

/** Asks for the protection of the database shown, and confirms what it does to it. */
export async function confirmProtection(page: Page, m: Messages): Promise<void> {
  await page.getByRole("button", { name: m.protect.submit }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(m.protect.confirmRestart)).toBeVisible();
  await dialog.getByTestId("protect-confirm").click();
}

/**
 * Opens the page that protects a database, by its link, and leaves it for the overview before it asks for the database:
 * it reads the settings first, held back meanwhile. Gives the request it then sends for the database.
 */
export async function askedOnceLeft(page: Page, m: Messages, link: Locator): Promise<string> {
  await expect(link).toBeVisible();
  const left = Promise.withResolvers<undefined>();
  await page.route("**/api/settings", async (route) => {
    await left.promise;
    await route.continue();
  });
  const settings = page.waitForRequest("**/api/settings");
  await link.click();
  await settings;
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
  const asked = page.waitForRequest(/\/api\/(?:platform|manual)\/databases\/[^/]+$/u);
  left.resolve(undefined);
  const request = await asked;
  await page.unroute("**/api/settings");
  return `${request.method()} ${new URL(request.url()).pathname}`;
}

/** Goes on from the agent's installation to the protection asked with it, as the strict level does: with a button. */
export async function protectNext(page: Page, m: Messages): Promise<void> {
  await page.getByRole("button", { name: m.procedure.next }).click();
  await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible();
}

/** Chooses the minute of five minutes ago with its shortcut, none being chosen, and opens the confirmation. */
export async function chooseFiveMinutesAgo(page: Page, m: Messages): Promise<void> {
  await expect(page.getByText(m.restoreDatabase.chooseMinute)).toBeVisible();
  await expect(page.getByTestId("restore-submit")).toBeDisabled();
  await page.locator(".ui-datetime .ui-chip").first().click();
  await page.getByTestId("restore-submit").click();
}

/**
 * Chooses an action in the menu of a database's row in a list of the databases (`databases` or
 * `restored-databases`), the button of the menu named after the database: deactivate, keep longer, discard. An action
 * that asks a confirmation ends its name with an ellipsis.
 */
export async function chooseInRowMenu(
  page: Page,
  m: Messages,
  list: "databases" | "restored-databases",
  name: string,
  action: string,
): Promise<void> {
  await page
    .getByTestId(list)
    .getByRole("button", { name: m.databases.more.replace("{name}", name), exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: new RegExp(`^${action.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}…?$`, "u") })
    .click();
}

/** Opens what few people need on the page of the security, folded at its end. */
export async function openMore(page: Page, m: Messages): Promise<void> {
  const more = page.getByRole("button", { name: m.security.more });
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
}

/** Sets the password of the backups of an account that has none: its passkey, which has a PRF, opens the key. */
export async function setPassphrase(page: Page, m: Messages, passphrase: string): Promise<void> {
  await page.getByTestId("account-link").click();
  await openMore(page, m);
  await page.getByRole("button", { name: m.security.backupPasswordChoose }).click();
  const window = page.getByRole("dialog", { name: m.security.backupPasswordTitle });
  await window.getByLabel(m.security.backupPassword, { exact: true }).fill(passphrase);
  await window.getByLabel(m.visit.account.again, { exact: true }).fill(passphrase);
  await window.getByRole("button", { name: m.security.backupPasswordSave }).click();
  await expect(page.getByTestId("passphrase-state")).toHaveText(m.security.backupPasswordSet);
}

/** Types a recovery code on the page that gets back in, from the sign-in. Leads to the choice of a new way in. */
export async function typeRecoveryCode(page: Page, m: Messages, code: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: m.signIn.lost }).click();
  await page.getByRole("link", { name: m.lost.useFile }).click();
  await page.getByRole("button", { name: m.recover.file.codesOnly }).click();
  await page.getByLabel(m.recover.file.code, { exact: true }).fill(code);
  await page.getByRole("button", { name: m.recover.file.submit }).click();
}

/** Drops the text of a file into the field of that name. */
export async function giveFile(place: Page | Locator, label: string, text: string): Promise<void> {
  await place.getByLabel(label, { exact: true }).setInputFiles({
    name: "pitrus-rescue.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
}

/** Makes a new rescue file from the page of the security, and reads it. */
export async function newRescueFile(page: Page, m: Messages): Promise<{ name: string; text: string }> {
  await page.getByRole("button", { name: m.security.newFile }).click();
  const window = page.getByRole("dialog", { name: m.security.newFileTitle });
  const file = await downloaded(page, () => window.getByRole("button", { name: m.security.newFileCreate }).click());
  await expect(window.getByRole("button", { name: m.security.newFileDone })).toBeDisabled();
  await window.getByLabel(m.rescueFile.confirm).check();
  await window.getByRole("button", { name: m.security.newFileDone }).click();
  await expect(window).toBeHidden();
  return file;
}

/**
 * Whether the window that has the focus and its veil are painted over every other window: over the middle of the window
 * itself, and over the corners of the others. A click would not tell: the windows below let it through to the one that
 * awaits an answer, even hidden under them. Written as a string: the tests are type-checked without the types of the
 * DOM.
 */
const IN_FRONT = `(() => {
  const shown = document.activeElement.closest("[role=dialog]");
  const veil = shown.previousElementSibling;
  const windows = [...document.querySelectorAll("[role=dialog], [role=alertdialog]")];
  const layers = [...windows, ...document.querySelectorAll(".ui-overlay")];
  const before = layers.map((layer) => layer.style.pointerEvents);
  layers.forEach((layer) => { layer.style.pointerEvents = "auto"; });
  const at = (x, y) => document.elementFromPoint(x, y);
  const { left, top, width, height } = shown.getBoundingClientRect();
  const inFront = shown.contains(at(left + width / 2, top + height / 2));
  const veiled = windows.filter((other) => other !== shown).every((other) => {
    const box = other.getBoundingClientRect();
    return [box.left + 24, box.right - 24].every((x) =>
      [box.top + 24, box.bottom - 24].every((y) => at(x, y) === veil || shown.contains(at(x, y))));
  });
  layers.forEach((layer, index) => { layer.style.pointerEvents = before[index]; });
  return { others: windows.length - 1, inFront, veiled };
})()`;

/** The passphrase asked for while another window waits for the unlock: in front of it, its field ready to type in. */
export async function expectPassphraseInFront(page: Page, m: Messages): Promise<void> {
  const unlock = page.getByRole("dialog", { name: m.unlock.title });
  await expect(unlock.getByLabel(m.unlock.label)).toBeFocused();
  expect(await page.evaluate<unknown>(IN_FRONT)).toEqual({ others: 1, inFront: true, veiled: true });
}

/**
 * Cancels the passphrase asked for in front of the window `first`, by Escape or by its button: it closes alone, and
 * `first` says so and takes the focus back.
 */
export async function cancelPassphraseOver(
  page: Page,
  m: Messages,
  first: Locator,
  how: "Escape" | "button",
): Promise<void> {
  const unlock = page.getByRole("dialog", { name: m.unlock.title });
  await expectPassphraseInFront(page, m);
  if (how === "Escape") {
    await page.keyboard.press("Escape");
  } else {
    await unlock.getByRole("button", { name: m.unlock.cancel }).click();
  }
  await expect(unlock).toBeHidden();
  await expect(first).toBeVisible();
  await expect(first.getByRole("alert")).toHaveText(m.errors.unlock_cancelled);
  // On the window itself or on one of its controls; it is the only one left.
  await expect
    .poll(() => page.evaluate<boolean>("document.activeElement?.closest('[role=dialog]') !== null"))
    .toBe(true);
}
