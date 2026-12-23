import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { ageStreamEncryption } from "@pitrus/core";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { masterKeyFile } from "../src/keys/master-key-file.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, portOf, SETUP_TOKEN } from "./settings.ts";
import { finishKeySetup } from "./steps.ts";

// The tool backups (docs/adr/0032), on a server with no bucket: the restore offered before the first account, which
// says why it cannot go on and never sends the master key; then the interface key certified by the master key at the
// first visit, the overview waiting for the storage, and the audit log. The restore itself, against a bucket, is in
// apps/server/test/restore.integration.test.ts.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };
const STORAGE_SECRET = "e2e-tool-backup-storage-secret-0123456789";

let m: Messages;
let context: BrowserContext;
let page: Page;
const sent: { path: string; body: string }[] = [];
const problems: string[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  context = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
    acceptDownloads: true,
  });
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      sent.push({ path: `${request.method()} ${url.pathname}`, body: request.postData() ?? "" });
    }
  });
  page = await context.newPage();
  page.on("console", (message) => {
    // The refusals the test provokes: a wrong token, and a storage that cannot be reached.
    if (message.type() === "error" && !/status of (40[0139]|429|502)/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await addAuthenticator(page, { prf: true });
});

test.afterAll(async () => {
  await context.close();
});

test("offers the restore before the first account, and says why it cannot go on", async () => {
  // A long journey, four searches and a wait for the storage's last attempt: under the load of a whole `pnpm e2e`,
  // more than the default 30 s.
  test.slow();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: m.setup.title })).toBeVisible();
  await page.getByTestId("restore-link").click();
  await expect(page.getByRole("heading", { name: m.restore.title })).toBeVisible();
  await expectAccessible(page);

  const pair = await ageStreamEncryption.generateKeyPair();
  await page.getByLabel(m.setup.tokenLabel).fill("not-the-setup-token-0123456789abcdef");
  await page.getByLabel(m.settings.endpoint, { exact: true }).fill("http://127.0.0.1:9");
  await page.getByLabel(m.settings.bucket, { exact: true }).fill("pitrus-backups");
  await page.getByLabel(m.settings.accessKeyId, { exact: true }).fill("e2e-access-key");
  await page.getByLabel(m.settings.secretAccessKey, { exact: true }).fill(STORAGE_SECRET);
  await page.getByLabel(m.masterKeyInput.pasteLabel).fill("not a key");
  const find = page.getByRole("button", { name: m.restore.find });
  await find.click();
  await expect(page.getByRole("alert")).toHaveText(m.errors.not_a_key);

  await page.getByLabel(m.masterKeyInput.pasteLabel).fill(masterKeyFile(pair, new Date()));
  await find.click();
  await expect(page.getByRole("alert")).toHaveText(m.errors.invalid_setup_token);
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await find.click();
  // An address of this machine is refused before any connection, under the rule of outbound addresses.
  await expect(page.getByRole("alert")).toHaveText(m.errors.outbound_address_refused);
  await page.getByLabel(m.settings.endpoint, { exact: true }).fill("https://storage.example.invalid");
  await find.click();
  // The storage is asked five times, 3 s of waits between the attempts, before Pitrus says it cannot be reached: more
  // than the default delay of an expectation leaves under load.
  await expect(page.getByRole("alert")).toHaveText(m.errors.storage_unreachable, { timeout: 30_000 });

  // Only the certification key the master key derives went to the server: never the master key itself.
  const listings = sent.filter(({ path }) => path === "POST /api/setup/restore/backups");
  expect(listings).toHaveLength(3);
  for (const { body } of sent) {
    expect(body).not.toMatch(/AGE-SECRET-KEY/iu);
  }
  expect(JSON.parse(listings[1]?.body ?? "{}")).toMatchObject({
    certificationKey: expect.stringMatching(/^pitrus-sign-pub1/u),
  });

  // With backups found, listed here by the test: the most recent this version reads is chosen first, a backup of a
  // later version says so, and the objects refused are said under the list.
  const listing = {
    backups: [
      {
        interface: "lost-server-c",
        backup: "20261220-120000-000",
        created: "2026-12-20T12:00:00.000Z",
        readable: false,
      },
      {
        interface: "lost-server-b",
        backup: "20261219-120000-000",
        created: "2026-12-19T12:00:00.000Z",
        readable: true,
      },
      {
        interface: "lost-server-a",
        backup: "20261218-120000-000",
        created: "2026-12-18T12:00:00.000Z",
        readable: true,
      },
    ].map((backup) => ({ ...backup, schema: "0001_initial", sealedKey: "" })),
    refused: 2,
    newInterface: { interface: "new-server", verifyingKey: "" },
  };
  await page.route("**/api/setup/restore/backups", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(listing) }),
  );
  await find.click();
  await expect(page.getByRole("heading", { name: m.restore.chooseTitle })).toBeVisible();
  await expect(page.getByTestId("restore-refused")).toHaveText(m.restore.refused.replace("{count}", "2"));
  const cards = page.getByRole("radio");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(1)).toBeChecked();
  await expect(page.getByTestId("restore-chosen")).toContainText("lost-server-b");
  await expect(page.getByText(m.restore.laterHint.replace("{interface}", "lost-server-c"))).toBeVisible();
  await cards.nth(2).click();
  await expect(page.getByTestId("restore-chosen")).toContainText("lost-server-a");
  await expectAccessible(page);
  await page.unroute("**/api/setup/restore/backups");

  // Back to where to look: the fields kept what was typed, and the way to a first account is there.
  await page.getByRole("button", { name: m.restore.edit }).click();
  await expect(page.getByLabel(m.settings.bucket, { exact: true })).toHaveValue("pitrus-backups");
  await page.getByRole("link", { name: m.restore.backToSetup }).click();
  await expect(page.getByRole("heading", { name: m.setup.title })).toBeVisible();
});

test("says when the first visit could not certify the interface key, and certifies it from the overview", async () => {
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.setup.submit }).click();
  await page.getByLabel(m.recoveryCodes.confirm).check();
  await page.getByRole("button", { name: m.recoveryCodes.continue }).click();
  await finishKeySetup(page, m);

  // The certification fails once, as a server that cannot be reached would: the screen says so, and stays.
  await page.route("**/api/tool-backup/certificate", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ code: "storage_unreachable" }),
    }),
  );
  await expect(page.getByTestId("master-public-key")).toHaveText(/^age1pq1/u);
  await page.getByRole("button", { name: m.masterKey.download }).click();
  await page.getByLabel(m.masterKey.confirm).check();
  await page.getByRole("button", { name: m.masterKey.finish }).click();
  await expect(page.getByTestId("master-key-uncertified")).toHaveText(m.masterKey.uncertified);
  await expect(page.getByRole("alert")).toHaveText(m.errors.storage_unreachable);
  await page.unroute("**/api/tool-backup/certificate");
  await page.getByRole("button", { name: m.masterKey.toOverview }).click();

  // The overview offers it again, without a storage, and the passkey opens the master key kept.
  const panel = page.getByTestId("tool-backup");
  await expect(panel.getByRole("heading", { name: m.toolBackup.title })).toBeVisible();
  await expect(panel).toContainText(m.toolBackup.waitsForCertificate);
  await panel.getByTestId("tool-backup-certify").click();
  await expect(panel.getByTestId("tool-backup-certify")).toBeHidden();
  await expect(panel).toContainText(m.toolBackup.waitsForStorage);
  await expect(panel.getByTestId("tool-backup-certify")).toBeHidden();
  const status = (await (await page.request.get("/api/tool-backup")).json()) as {
    missing: string[];
    certified: boolean;
  };
  expect(status).toMatchObject({ missing: ["storage"], certified: true });
  await expectAccessible(page);

  // The restore is closed once an account exists.
  await page.goto("/setup/restore");
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  const row = page.getByTestId("audit-log").locator('tr[data-action="tool_backup_certified"]');
  await expect(row).toContainText(m.audit.actions.toolBackupCertified);
  for (const { body } of sent) {
    expect(body).not.toMatch(/AGE-SECRET-KEY/iu);
  }
});

test("ran without an error in the console", () => {
  expect(problems).toEqual([]);
});
