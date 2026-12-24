import { expect, type Locator, type Page } from "@playwright/test";

import type { Messages } from "../src/i18n/messages.ts";
import { SETUP_TOKEN } from "./settings.ts";

// Steps that several suites go through: those of the first visit, and the passphrase an unlock asks for.

/** The first account, whose passkey must open keys: made with the setup token, it leads to the rescue file. */
export async function createFirstAccount(page: Page, m: Messages): Promise<void> {
  await page.goto("/setup");
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.setup.submit }).click();
  await expect(page.getByRole("heading", { name: m.rescueFile.title })).toBeVisible();
}

export interface RescueFile {
  /** The whole text of the file, which stands for the master key wherever Pitrus asks for it. */
  readonly text: string;
  readonly recoveryCodes: string[];
}

/** Downloads the rescue file, named with the short fingerprint of the master key, and reads it. */
export async function downloadRescueFile(page: Page, m: Messages): Promise<RescueFile & { readonly name: string }> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: m.rescueFile.download }).click(),
  ]);
  const name = download.suggestedFilename();
  expect(name).toMatch(/^pitrus-rescue-localhost-[0-9a-f]{8}\.txt$/u);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return { name, text, recoveryCodes: text.match(/[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}/gu) ?? [] };
}

/**
 * The second step of the first visit: the rescue file downloaded, then the master key kept sealed by Pitrus, or, not
 * kept, the file provided once more. Leads to the first settings.
 */
export async function finishRescueFile(page: Page, m: Messages, { kept = true } = {}): Promise<RescueFile> {
  await expect(page.getByRole("heading", { name: m.rescueFile.title })).toBeVisible();
  const { name, text, recoveryCodes } = await downloadRescueFile(page, m);
  expect(recoveryCodes).toHaveLength(10);
  await page.getByLabel(m.rescueFile.confirm).check();
  const next = page.getByRole("button", { name: m.rescueFile.continue });
  if (!kept) {
    await page.getByRole("button", { name: m.rescueFile.options }).click();
    await page.getByLabel(m.masterKey.provide).check();
    // Not kept, the key exists nowhere else: going on asks for the file downloaded.
    await next.click();
    await expect(page.getByRole("alert")).toHaveText(m.errors.not_a_key);
    // The proof takes the file itself: there is nothing to paste on the first visit.
    await expect(page.getByLabel(m.masterKeyInput.pasteLabel)).toBeHidden();
    await page.getByLabel(m.masterKeyInput.fileLabel).setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from(text, "utf8"),
    });
  }
  await next.click();
  await expect(page.getByRole("heading", { name: m.firstSettings.title })).toBeVisible();
  return { text, recoveryCodes };
}

/** Leaves the first settings for later: the installation stays at the strict level until someone chooses. */
export async function leaveFirstSettings(page: Page, m: Messages): Promise<void> {
  await page.getByRole("button", { name: m.firstSettings.later }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
}

/** The whole first visit, its settings left for later. */
export async function firstVisit(page: Page, m: Messages): Promise<RescueFile> {
  await createFirstAccount(page, m);
  const file = await finishRescueFile(page, m);
  await leaveFirstSettings(page, m);
  return file;
}

/** Asks for the protection of the database shown, and confirms what it does to it. */
export async function confirmProtection(page: Page, m: Messages): Promise<void> {
  await page.getByRole("button", { name: m.protect.submit }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(m.protect.confirmRestart)).toBeVisible();
  await dialog.getByTestId("protect-confirm").click();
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

/** Sets the passphrase of an account that has none, from its page: its passkey, which has a PRF, unlocks the key. */
export async function setPassphrase(page: Page, m: Messages, passphrase: string): Promise<void> {
  await page.getByTestId("account-link").click();
  await page.getByRole("button", { name: m.account.setPassphrase }).click();
  const window = page.getByRole("dialog", { name: m.keySetup.passphraseTitle });
  await window.getByLabel(m.keySetup.passphraseLabel).first().fill(passphrase);
  await window.getByLabel(m.keySetup.confirmLabel).fill(passphrase);
  await window.getByRole("button", { name: m.account.passphraseSubmit }).click();
  await expect(page.getByTestId("passphrase-state")).toHaveText(m.account.passphraseSet);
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
