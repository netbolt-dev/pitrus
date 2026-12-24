import { expect, type Locator, type Page } from "@playwright/test";

import type { Messages } from "../src/i18n/messages.ts";

// Steps that several suites go through: those of the first visit, and the passphrase an unlock asks for.

/** Protects the keys of a new account with its passkey, which must have a PRF. */
export async function finishKeySetup(page: Page, m: Messages): Promise<void> {
  await expect(page.getByRole("heading", { name: m.keySetup.title })).toBeVisible();
  await page.getByRole("button", { name: m.keySetup.passkey }).click();
}

/**
 * Creates the master key and downloads it, named with the short fingerprint of its public key; then has Pitrus keep
 * it sealed, or, not kept, provides the file once more to finish. The text of the file.
 */
export async function finishMasterKey(page: Page, m: Messages, { kept = true } = {}): Promise<string> {
  await expect(page.getByRole("heading", { name: m.masterKey.title })).toBeVisible();
  await expect(page.getByTestId("master-public-key")).toHaveText(/^age1pq1/u);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: m.masterKey.download }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^pitrus-master-key-localhost-[0-9a-f]{8}\.txt$/u);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  await page.getByLabel(m.masterKey.confirm).check();
  const finish = page.getByRole("button", { name: m.masterKey.finish });
  if (!kept) {
    await page.getByLabel(m.masterKey.provide).check();
    // Not kept, the key exists nowhere else: finishing asks for the file downloaded.
    await finish.click();
    await expect(page.getByRole("alert")).toHaveText(m.errors.not_a_key);
    // The proof takes the file itself: there is nothing to paste on the first visit.
    await expect(page.getByLabel(m.masterKeyInput.pasteLabel)).toBeHidden();
    await page.getByLabel(m.masterKeyInput.fileLabel).setInputFiles({
      name: download.suggestedFilename(),
      mimeType: "text/plain",
      buffer: Buffer.from(text, "utf8"),
    });
  }
  await finish.click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  return text;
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
