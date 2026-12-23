import { expect, type Page } from "@playwright/test";

import type { Messages } from "../src/i18n/messages.ts";

// Steps of the first visit that several suites go through.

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
