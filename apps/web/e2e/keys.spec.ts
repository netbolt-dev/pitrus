import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";

import { ageStreamEncryption } from "@pitrus/core";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { randomBytes } from "../src/keys/encoding.ts";
import { rescueFile } from "../src/keys/master-key-file.ts";
import { seal } from "../src/keys/sealing.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator, withholdPrf } from "./authenticator.ts";
import { languageOf, portOf } from "./settings.ts";
import {
  cancelPassphraseOver,
  openMore,
  createFirstAccount,
  finishRescueFile,
  downloadRescueFile,
  goStrict,
  saveVisitPlatform,
  saveVisitStorage,
  setPassphrase,
  skipAlerts,
} from "./steps.ts";

// The keys of an installation (docs/adr/0011): the master key made and downloaded on the first visit, then kept sealed
// or provided; the platform key sealed, handed over for a while and forgotten; the settings whose secrets the server
// never sends back. A first administrator has a passkey with PRF; a second has one without, and falls back on a
// passphrase. Every request is watched: neither the output of PRF, nor a passphrase, nor a private key reaches the
// server, and the secrets of the settings travel once, to be saved.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };

const PASSPHRASE = "correct horse battery staple";
const NEW_PASSPHRASE = "a new passphrase after the reset";
const PLATFORM_KEY = "e2e-platform-key-0123456789abcdefghij";
const STORAGE_SECRET = "e2e-storage-secret-0123456789abcdefghij";
const WEBHOOK = "https://alerts.example.invalid/hook/e2e-0123456789abcdefghij";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
let grace: BrowserContext;
let guest: Page;
let masterKeyFile = "";
/** The bodies of the requests sent to the API, by path. */
const sent: { path: string; body: string }[] = [];
const problems: string[] = [];

function baseURL(): string {
  return `http://localhost:${String(portOf(test.info().project.name))}`;
}

async function watched(context: BrowserContext): Promise<Page> {
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      sent.push({ path: `${request.method()} ${url.pathname}`, body: request.postData() ?? "" });
    }
  });
  const created = await context.newPage();
  created.on("console", (message) => {
    if (message.type() === "error" && !/status of 40[0139]|status of 429/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  created.on("pageerror", (error) => problems.push(error.message));
  return created;
}

async function saveRecoveryCodes(target: Page): Promise<void> {
  await expect(target.getByRole("heading", { name: m.visit.codes.title })).toBeVisible();
  await target.getByRole("button", { name: m.visit.codes.download }).click();
  await target.getByLabel(m.visit.codes.confirm).check();
  await target.getByRole("button", { name: m.visit.codes.enter }).click();
}

async function openSettings(target: Page): Promise<void> {
  await target
    .getByRole("navigation", { name: m.nav.label })
    .getByRole("link", { name: m.nav.settings, exact: true })
    .click();
  await expect(target.getByRole("heading", { name: m.settings.title, level: 1 })).toBeVisible();
}

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  const options = { baseURL: baseURL(), locale: languageOf(testInfo.project.name).locale };
  ada = await browser.newContext({ ...options, acceptDownloads: true });
  page = await watched(ada);
  await addAuthenticator(page, { prf: true });
  grace = await browser.newContext(options);
  guest = await watched(grace);
  await addAuthenticator(guest, { prf: false });
});

test.afterAll(async () => {
  await ada.close();
  await grace.close();
});

test("on the first visit, seals the keys with the passkey, then has the rescue file kept", async () => {
  // A long journey, its passkeys and three checks of accessibility: under the load of a whole `pnpm e2e`, more than
  // the default 30 s.
  test.slow();
  await createFirstAccount(page, m);
  await saveVisitStorage(page, m, { secretAccessKey: STORAGE_SECRET });
  await saveVisitPlatform(page, m, "manual");
  await expectAccessible(page);
  // Until the rescue file is kept, every page leads to what is missing. A page closed loses the file: the next one
  // takes new codes, once the account confirmed.
  const lost = await downloadRescueFile(page, m);
  await page.goto("/audit-log");
  await expect(page).toHaveURL(/\/visit$/u);
  await page.goto("/visit/rescue-file");
  await expect(page.getByTestId("new-codes")).toBeVisible();
  await expect(page.getByRole("button", { name: m.visit.continue })).toBeDisabled();
  await expectAccessible(page);
  const file = await finishRescueFile(page, m);
  masterKeyFile = file.text;
  expect(new Set([...lost.recoveryCodes, ...file.recoveryCodes]).size).toBe(20);

  // All but the key is in comments, as age-keygen writes them: age reads the file as it is.
  const lines = masterKeyFile.trimEnd().split("\n");
  expect(lines.filter((line) => !line.startsWith("#"))).toEqual([expect.stringMatching(/^AGE-SECRET-KEY-PQ-1\w+$/u)]);
  await skipAlerts(page, m);
  await page.goto("/visit/rescue-file");
  await expect(page).toHaveURL(/\/$/u);
  await goStrict(page, m);
  const { masterKey } = (await (await page.request.get("/api/keys")).json()) as { masterKey: { publicKey: string } };
  expect(lines).toContain(`# public key: ${masterKey.publicKey}`);
  await page.goto("/");
});

test("lists the next steps, and saves the storage and the alert channel without ever showing their secrets", async () => {
  // A long journey, and a check of the key that waits for the storage's last attempt: under the load of a whole
  // `pnpm e2e`, more than the default 30 s.
  test.slow();
  // The visit saved the storage and the access: the alert channel is left, among the three.
  const steps = page.getByTestId("next-steps");
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  await expect(steps.getByText(m.kit.stepDone)).toHaveCount(2);
  await steps.getByRole("link", { name: m.overview.nextAlert }).click();
  await expect(page).toHaveURL(/\/settings#alerts$/u);

  await page.getByLabel(m.settings.endpoint, { exact: true }).fill("https://storage.example.invalid");
  await page.getByLabel(m.settings.region, { exact: true }).fill("Not A Region");
  await page.getByLabel(m.settings.bucket, { exact: true }).fill("test-bucket");
  await page.getByLabel(m.settings.prefix, { exact: true }).fill("pitrus-e2e");
  await page.getByLabel(m.settings.accessKeyId, { exact: true }).fill("e2e-access-key-id");
  await page.getByLabel(m.settings.secretAccessKey).fill(STORAGE_SECRET);
  // A setting the server refuses is named by the field that holds it.
  await page.getByRole("button", { name: m.settings.saveStorage }).click();
  await expect(page.locator("#storage").getByRole("alert")).toContainText(
    format(m.errors.invalidField, { field: m.settings.region }),
  );
  await page.getByLabel(m.settings.region, { exact: true }).fill("test-region");
  await page.getByLabel(m.settings.secretAccessKey).fill(STORAGE_SECRET);
  // The settings read again after the save come back only once the next choice is made, as on a slow network: the
  // reload never takes back a choice made meanwhile.
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "GET") await released;
    await route.fallback();
  });
  await page.getByRole("button", { name: m.settings.saveStorage }).click();
  await expect(page.locator("#storage").getByRole("status")).toHaveText(m.settings.saved);
  await expect(page.getByLabel(m.settings.secretAccessKey)).toHaveValue("");

  // Once the storage exists, who deletes old backups is saved alone. Letting Pitrus delete is confirmed by typing what
  // it would delete from: before Pitrus has read the bucket it cannot tell which databases, and the path of the
  // installation in the bucket is typed, never the bucket alone, which holds every backup.
  await page.getByLabel(m.settings.retentionPitrus).check();
  const reloaded = page.waitForResponse(
    (response) => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/settings",
  );
  release();
  await reloaded;
  await page.unroute("**/api/settings");
  await expect(page.getByLabel(m.settings.retentionPitrus)).toBeChecked();
  await page.getByRole("button", { name: m.settings.saveRetention }).click();
  const confirmation = page.getByRole("alertdialog", { name: m.settings.retentionConfirmTitle });
  await expect(confirmation.getByText(m.settings.retentionConfirmUnknown)).toBeVisible();
  const confirm = confirmation.getByRole("button", { name: m.settings.retentionConfirm, exact: true });
  await confirmation.getByLabel(format(m.kit.typeToConfirm, { name: "test-bucket/pitrus-e2e" })).fill("test-bucket");
  await expect(confirm).toBeDisabled();
  await confirmation
    .getByLabel(format(m.kit.typeToConfirm, { name: "test-bucket/pitrus-e2e" }))
    .fill("test-bucket/pitrus-e2e");
  await confirm.click();
  await expect(page.locator("#old-copies").getByRole("status")).toHaveText(m.settings.saved);

  // A deleting key leaves the history unprotected: every page says so. With lifecycle rules too, until a check of
  // the key proves that it may not delete, which the storage of these tests never answers.
  await expect(page.getByTestId("history-unprotected")).toBeVisible();
  await page.getByLabel(m.settings.retentionLifecycle).check();
  await page.getByRole("button", { name: m.settings.saveRetention }).click();
  await expect(page.locator("#old-copies").getByRole("status")).toHaveText(m.settings.saved);
  await expect(page.getByTestId("history-unprotected")).toBeVisible();

  await page
    .getByRole("radiogroup", { name: m.settings.format })
    .getByRole("radio", { name: m.settings.formatSlack })
    .check();
  await page.getByLabel(m.settings.url).fill(WEBHOOK);
  await page.getByRole("button", { name: m.settings.saveAlert }).click();
  await expect(page.locator("#alerts").getByRole("status")).toHaveText(m.settings.saved);
  await expect(page.getByLabel(m.settings.url)).toHaveValue("");

  await page.reload();
  await expect(page.getByLabel(m.settings.bucket, { exact: true })).toHaveValue("test-bucket");
  await expect(page.locator("#storage").getByText(m.settings.secretSet)).toBeVisible();
  await expect(page.locator("#alerts").getByText(m.settings.urlSet)).toBeVisible();
  // The protection of the history: the kept duration, the rules to set in the bucket and the key's policy, and a check
  // of the key, which cannot reach the storage of these tests.
  const duration = page.getByLabel(m.settings.keepDays);
  await expect(duration).toHaveValue("30");
  // The delay follows the duration as it is typed, from the margins the server gives: two days fewer, two days less.
  const delay = page.locator("#old-copies").getByTestId("erasure-delay");
  await expect(delay).toBeVisible();
  const days = async () => Number(/\d+/u.exec((await delay.textContent()) ?? "")?.[0]);
  const before = await days();
  expect(before).toBeGreaterThan(30);
  await duration.press("ArrowDown");
  await duration.press("ArrowDown");
  await expect.poll(days).toBe(before - 2);
  await duration.press("ArrowUp");
  await duration.press("ArrowUp");
  await expect.poll(days).toBe(before);
  // The rules to set are long: folded until the person opens them.
  const protection = page.getByTestId("retention");
  const rules = protection.getByRole("button", { name: m.retention.rulesTitle, exact: true });
  await expect(rules).toHaveAttribute("aria-expanded", "false");
  await expect(protection.getByText("NoncurrentVersionExpiration")).toHaveCount(0);
  await rules.click();
  await expect(protection.getByText("NoncurrentVersionExpiration").first()).toBeVisible();
  await rules.click();
  await expect(protection.getByText("NoncurrentVersionExpiration")).toHaveCount(0);
  await expect(protection.getByText(m.retention.policyTitle)).toBeVisible();
  await protection.getByTestId("check-key").click();
  // The storage is asked five times, 3 s of waits between the attempts, before the check says it failed: more than
  // the default delay of an expectation leaves under load.
  await expect(protection.getByText(m.retention.checkFailed)).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page);
  const shown = await page.request.get("/api/settings");
  const text = await shown.text();
  expect(text).not.toContain(STORAGE_SECRET);
  expect(text).not.toContain(WEBHOOK);
  expect(await page.content()).not.toContain(STORAGE_SECRET);
});

test("shows on the overview that the storage cannot be read, without its secret or the alert channel's", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
  const monitoring = page.getByTestId("monitoring");
  await expect(monitoring.getByRole("heading", { name: m.monitoring.title })).toBeVisible();
  await monitoring.getByRole("button", { name: m.monitoring.checkNow }).click();
  // The storage of these tests does not exist: the round says so at the top of the page, with the way to its settings,
  // and shows no window it could not read.
  const banner = page.getByTestId("storage-unreachable");
  await expect(banner).toHaveAttribute("role", "status", { timeout: 30_000 });
  await expect(banner).toContainText(m.monitoring.storageUnreachable.split("{time}")[0] ?? "");
  await expect(banner.getByRole("link", { name: m.monitoring.storageAction })).toBeVisible();
  await expect(monitoring.getByRole("table")).toHaveCount(0);
  const shown = await (await page.request.get("/api/monitoring")).text();
  expect(shown).not.toContain(STORAGE_SECRET);
  expect(shown).not.toContain(WEBHOOK);
  await page
    .getByRole("navigation", { name: m.nav.label })
    .getByRole("link", { name: m.nav.settings, exact: true })
    .click();
});

test("leads from a monitoring with no agent yet to the protection of a first database", async () => {
  const now = new Date().toISOString();
  const findings = {
    status: "checked",
    missing: [],
    checkedAt: now,
    attemptedAt: now,
    alertChannelSet: true,
    agents: [],
    issues: [],
    alerts: [],
  };
  await page.route("**/api/monitoring", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(findings) }),
  );
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
  const monitoring = page.getByTestId("monitoring");
  await expect(monitoring.getByText(m.monitoring.noAgent)).toBeVisible();
  await monitoring.getByRole("link", { name: m.monitoring.protectFirst }).click();
  await expect(page).toHaveURL(/\/databases$/u);
  await page.unroute("**/api/monitoring");
  await page
    .getByRole("navigation", { name: m.nav.label })
    .getByRole("link", { name: m.nav.settings, exact: true })
    .click();
});

test("shows a full backup older than its schedule allows", async () => {
  // The round's findings, as the server answers them for a database whose last full backup is overdue.
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const findings = {
    status: "checked",
    missing: [],
    checkedAt: now.toISOString(),
    attemptedAt: now.toISOString(),
    alertChannelSet: true,
    agents: [
      {
        agent: "agent-overdue",
        stateWritten: now.toISOString(),
        lastChange: now.toISOString(),
        silent: false,
        databases: [
          {
            database: "db-overdue",
            databaseName: "orders",
            chains: 1,
            window: [{ start: ago(9), end: now.toISOString() }],
            latestFullBackup: ago(9),
            lastUpload: now.toISOString(),
            uploadLagSeconds: 4,
            retainedLogBytes: 4096,
            released: false,
            warnings: ["backup-overdue"],
            restore: null,
          },
        ],
      },
    ],
    issues: [],
    alerts: [],
  };
  await page.route("**/api/monitoring", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(findings) }),
  );
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
  const overdue = page.getByTestId("monitoring").locator('[data-warning="backup-overdue"]');
  await expect(overdue).toContainText(m.monitoring.latestFullBackupOverdue.split("{time}")[1]?.trim() ?? "");
  await expectAccessible(page);
  await page.unroute("**/api/monitoring");
  await page
    .getByRole("navigation", { name: m.nav.label })
    .getByRole("link", { name: m.nav.settings, exact: true })
    .click();
});

test("seals the platform key, then unlocks it with the passkey to hand it over, and forgets it", async () => {
  const access = page.locator("#access");
  await expect(
    access.getByRole("heading", { name: format(m.settings.accessTitle, { platform: "Dokploy" }) }),
  ).toBeVisible();
  // On Dokploy, the two modes that take a key say whose key it is, a member created for Pitrus with its rights, and that
  // it must have no limit of requests: the manual mode takes none.
  await expect(access.getByText(m.platform.dokploy.dedicatedMember)).toHaveCount(2);
  await expect(access.getByText(m.platform.dokploy.keyWithoutLimit)).toHaveCount(2);
  await access.getByLabel(m.settings.modeSealed).check();
  await access.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" })).fill("https://panel.example.invalid");
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keyMissingState);

  await access.getByLabel(m.settings.keyLabel).fill(PLATFORM_KEY);
  await access.getByRole("button", { name: m.settings.sealKey }).click();
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);
  await expect(access.getByLabel(m.settings.keyLabel)).toHaveValue("");

  await expect(page.getByTestId("platform-key-held")).toHaveText(m.settings.notHeld);
  await access.getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  await expect(page.getByTestId("platform-key-held")).not.toHaveText(m.settings.notHeld);
  await access.getByRole("button", { name: m.settings.release }).click();
  await expect(page.getByTestId("platform-key-held")).toHaveText(m.settings.notHeld);
});

test("stops keeping the master key and keeps it again, only with the right key", async () => {
  const section = page.locator("#master-key");
  await expect(page.getByTestId("master-key-state")).toHaveText(m.settings.masterKeyKept);
  await section.getByRole("button", { name: m.settings.stopKeeping }).click();
  const pasted = section.getByLabel(m.masterKeyInput.pasteLabel);
  const submit = section.getByRole("button", { name: m.settings.stopKeeping });

  await pasted.fill("not a key at all");
  await submit.click();
  await expect(section.getByRole("alert")).toHaveText(m.errors.not_a_key);
  // A key without the post-quantum half, as age-keygen made them before: refused before anything else.
  await pasted.fill("AGE-SECRET-KEY-1NOTAREALKEY");
  await submit.click();
  await expect(section.getByRole("alert")).toHaveText(m.errors.not_hybrid_key);
  // The key of another installation.
  const other = await ageStreamEncryption.generateKeyPair();
  await pasted.fill(rescueFile(other, [], new Date(), { intro: "", codes: "", masterKey: "" }));
  await submit.click();
  await expect(section.getByRole("alert")).toHaveText(m.errors.wrong_master_key);

  await pasted.fill(masterKeyFile);
  await submit.click();
  await expect(section.getByRole("status")).toHaveText(m.settings.masterKeyStopped);
  await expect(page.getByTestId("master-key-state")).toHaveText(m.settings.masterKeyNotKept);

  await section.getByRole("button", { name: m.settings.keep }).click();
  await section.getByLabel(m.masterKeyInput.fileLabel).setInputFiles({
    name: "master-key.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(masterKeyFile),
  });
  await section.getByRole("button", { name: m.settings.keep }).click();
  await expect(section.getByRole("status")).toHaveText(m.settings.masterKeyKeptDone);
  await expect(page.getByTestId("master-key-state")).toHaveText(m.settings.masterKeyKept);
});

test("an administrator whose passkey has no PRF protects the keys with a passphrase", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.administrators }).click();
  await page.getByRole("button", { name: m.administrators.invite }).click();
  const link = (await page.getByTestId("invitation-link").textContent()) ?? "";

  await guest.goto(link);
  await guest.getByLabel(m.setup.nameLabel).fill("Grace Hopper");
  await guest.getByRole("button", { name: m.visit.account.createPasskey }).click();
  // The password of the backups is asked for in place, with the reason.
  await expect(guest.getByRole("heading", { name: m.visit.backupPassword.title })).toBeVisible();
  await expect(guest.getByText(m.visit.backupPassword.whyText)).toBeVisible();
  await expectAccessible(guest);

  const first = guest.getByLabel(m.visit.backupPassword.label, { exact: true });
  const second = guest.getByLabel(m.visit.account.again, { exact: true });
  const submit = guest.getByRole("button", { name: m.visit.continue });
  // What is wrong with the password is said under its field, before anything is sent.
  await first.fill("too short");
  await second.fill("too short");
  await submit.click();
  await expect(guest.getByText(format(m.errors.password_too_short, { count: "9" }))).toBeVisible();
  await first.fill(PASSPHRASE);
  await second.fill(`${PASSPHRASE}!`);
  await submit.click();
  await expect(guest.getByText(m.errors.passwords_differ)).toBeVisible();
  await second.fill(PASSPHRASE);
  await submit.click();
  await saveRecoveryCodes(guest);
  // The master key exists already: the new administrator goes straight to the overview.
  await expect(guest.getByRole("heading", { name: m.overview.title })).toBeVisible();
});

/** What says, in the row of an administrator, that the backups are open to them. */
const opened = (row: Locator) => row.getByText(m.administrators.backupsOpen, { exact: true });

async function ownFingerprint(target: Page): Promise<string> {
  await target.getByTestId("account-link").click();
  // First thing on the page of an account the backups are closed to; folded at its end otherwise.
  await expect(target.getByTestId("change-ways")).toBeVisible();
  if (!(await target.getByTestId("own-fingerprint").isVisible())) await openMore(target, m);
  const shown = target.getByTestId("own-fingerprint");
  await expect(shown).toHaveText(/^[0-9a-f]{4}( [0-9a-f]{4}){4}$/u);
  return (await shown.textContent()) ?? "";
}

/** Shares with Grace once Ada has compared the fingerprint of her account key with the one Grace reads her. */
async function shareWithGrace(fingerprint: string): Promise<void> {
  // Verifying the key and sharing with it are one gesture, in one dialog.
  const grace = page.getByTestId("administrator-Grace Hopper");
  await grace.getByRole("button", { name: m.administrators.verify }).click();
  const dialog = page.getByRole("dialog", { name: format(m.administrators.verifyTitle, { name: "Grace Hopper" }) });
  await expect(dialog.getByTestId("fingerprint-Grace Hopper")).toHaveText(fingerprint);
  const share = dialog.getByRole("button", { name: m.administrators.vouchAndShare });
  await expect(share).toBeDisabled();
  await dialog.getByLabel(format(m.administrators.checkFingerprint, { name: "Grace Hopper" })).check();
  await share.click();
  await expect(dialog).toBeHidden();
}

test("asks for the passphrase in front of the window that shares the keys, and shares nothing without it", async () => {
  await setPassphrase(page, m, PASSPHRASE);
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.administrators }).click();
  await withholdPrf(page);
  const grace = page.getByTestId("administrator-Grace Hopper");
  await grace.getByRole("button", { name: m.administrators.verify }).click();
  const dialog = page.getByRole("dialog", { name: format(m.administrators.verifyTitle, { name: "Grace Hopper" }) });
  await dialog.getByLabel(format(m.administrators.checkFingerprint, { name: "Grace Hopper" })).check();
  await dialog.getByRole("button", { name: m.administrators.vouchAndShare }).click();
  await cancelPassphraseOver(page, m, dialog, "Escape");
  await dialog.getByRole("button", { name: m.kit.cancel }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(opened(grace)).toHaveCount(0);
});

test("shares the keys with the new administrator, who unlocks them with the passphrase", async () => {
  const fingerprint = await ownFingerprint(guest);
  await page.reload();
  // Grace's new key is shown to Ada on every page until she vouches for it.
  await expect(page.getByTestId("unconfirmed-key")).toContainText("Grace Hopper");
  const grace = page.getByTestId("administrator-Grace Hopper");
  await expect(opened(grace)).toHaveCount(0);
  await expect(opened(page.getByTestId("administrator-Ada Lovelace"))).toBeVisible();
  await shareWithGrace(fingerprint);
  await expect(grace).toContainText(m.administrators.shared);
  await expect(opened(grace)).toBeVisible();
  await expect(grace).toContainText(format(m.administrators.holdsPlatformKey, { platform: "Dokploy" }));
  await expect(grace.getByRole("button", { name: m.administrators.verify })).toBeHidden();
  await expect(grace.getByRole("button", { name: m.administrators.share })).toBeHidden();
  await expect(page.getByTestId("unconfirmed-key")).toBeHidden();

  await openSettings(guest);
  const access = guest.locator("#access");
  await access.getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  const dialog = guest.getByRole("dialog", { name: m.unlock.title });
  // The passphrase is typed at once: the dialog gives the focus to its field, not to its close button.
  await expect(dialog.getByLabel(m.unlock.label)).toBeFocused();
  await expectAccessible(guest, "passphrase dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(m.unlock.label).fill(`${PASSPHRASE} wrong`);
  await dialog.getByRole("button", { name: m.unlock.submit }).click();
  await expect(dialog.getByRole("alert")).toHaveText(m.errors.wrong_passphrase);
  await expect(dialog.getByLabel(m.unlock.label)).toHaveValue("");
  await dialog.getByLabel(m.unlock.label).fill(PASSPHRASE);
  await dialog.getByRole("button", { name: m.unlock.submit }).click();
  await expect(dialog).toBeHidden();
  await expect(guest.getByTestId("platform-key-held")).not.toHaveText(m.settings.notHeld);

  // Signing out forgets the key the server held for the session.
  await guest.getByRole("button", { name: m.nav.signOut }).click();
  await guest.getByRole("button", { name: m.signIn.passkey }).click();
  // The menu shows before the sign-in leads to the overview, which would then take the place of the settings.
  await expect(guest.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
  await openSettings(guest);
  await expect(guest.getByTestId("platform-key-held")).toHaveText(m.settings.notHeld);
});

test("a cancelled passphrase unlocks nothing", async () => {
  await guest.locator("#access").getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  const dialog = guest.getByRole("dialog", { name: m.unlock.title });
  await dialog.getByRole("button", { name: m.unlock.cancel }).click();
  await expect(dialog).toBeHidden();
  await expect(guest.locator("#access").getByRole("alert")).toHaveText(m.errors.unlock_cancelled);
  await expect(guest.getByTestId("platform-key-held")).toHaveText(m.settings.notHeld);
});

test("asks for the current passphrase in front of the window that changes it", async () => {
  await guest.getByTestId("account-link").click();
  await guest.getByTestId("passphrase-state").waitFor();
  await guest
    .locator("section", { has: guest.getByTestId("passphrase-state") })
    .getByRole("button", { name: m.security.backupPasswordChange, exact: true })
    .click();
  const dialog = guest.getByRole("dialog", { name: m.security.backupPasswordTitle });
  await dialog.getByLabel(m.security.backupPassword, { exact: true }).fill(PASSPHRASE);
  await dialog.getByLabel(m.visit.account.again, { exact: true }).fill(PASSPHRASE);
  await dialog.getByRole("button", { name: m.security.backupPasswordSave }).click();
  await cancelPassphraseOver(guest, m, dialog, "button");
  await dialog.getByRole("button", { name: m.kit.cancel }).click();
  await expect(dialog).toBeHidden();
});

test("a stolen session changes no key, and a replaced account key receives nothing until it is checked", async ({
  browser,
}) => {
  // Someone copies Grace's session into a browser of their own, with a passkey of their own: not one of Grace's.
  const thief = await browser.newContext({ baseURL: baseURL(), extraHTTPHeaders: { origin: baseURL() } });
  await thief.addCookies(await grace.cookies());
  const request = thief.request;
  expect((await request.get("/api/session")).status()).toBe(200);
  const own = await ageStreamEncryption.generateKeyPair();
  const sealed = await seal(
    new TextEncoder().encode(own.privateKey.reveal()),
    { prfOutput: randomBytes(32) },
    { installationId: "any", accountId: "any", protectorId: "any" },
  );
  const attempts = [
    await request.post("/api/keys/account-key/reset", {
      data: { publicKey: own.publicKey, copy: { method: "passkey", credentialId: "thief-passkey", sealed } },
    }),
    await request.put("/api/keys/unlock-methods/passphrase", { data: { sealed } }),
    await request.delete("/api/keys/unlock-methods/passphrase"),
    await request.put("/api/settings/platform-access", {
      data: { mode: "sealed", panelUrl: "https://elsewhere.example.invalid" },
    }),
  ];
  for (const attempt of attempts) {
    expect(attempt.status()).toBe(403);
    expect(await attempt.json()).toEqual({ code: "confirmation_required" });
  }
  // Through the interface, adding a passkey asks first for one of Grace's, which this browser does not have.
  const stolen = await thief.newPage();
  await addAuthenticator(stolen, { prf: true });
  await stolen.goto("/settings/security/ways/add");
  await stolen.getByRole("button", { name: m.security.adding.createPasskey }).click();
  await expect(stolen.getByRole("alert")).toHaveText(m.errors.passkey_cancelled);
  await stolen.goto("/settings/security/ways");
  await expect(stolen.getByTestId("passkey")).toHaveCount(1);

  // Grace herself replaces her account key: the other sessions of her account close, the stolen one with them.
  const before = await ownFingerprint(guest);
  await guest.getByRole("button", { name: m.security.resetOpen }).click();
  const fields = guest.getByRole("alertdialog", { name: m.security.resetTitle });
  await fields.getByLabel(format(m.kit.typeToConfirm, { name: m.security.resetWord })).fill(m.security.resetWord);
  const reset = fields.getByRole("button", { name: m.security.resetConfirm, exact: true });
  await reset.click();
  // Her passkey has no PRF: the new key is sealed with a new passphrase.
  await expect(fields.getByRole("alert")).toHaveText(m.errors.prf_unavailable);
  await fields.getByLabel(m.security.backupPassword, { exact: true }).fill(NEW_PASSPHRASE);
  await fields.getByLabel(m.visit.account.again, { exact: true }).fill(NEW_PASSPHRASE);
  await reset.click();
  await expect(guest.getByText(m.security.resetDone)).toBeVisible();
  const after = await ownFingerprint(guest);
  expect(after).not.toBe(before);
  expect((await request.get("/api/session")).status()).toBe(401);
  await thief.close();

  // Ada is told on every page; the new key holds nothing, and receives nothing until its fingerprint is checked.
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
  await page.reload();
  await expect(page.getByTestId("unconfirmed-key")).toContainText("Grace Hopper");
  await page.getByTestId("unconfirmed-key").getByRole("link").click();
  const row = page.getByTestId("administrator-Grace Hopper");
  await expect(opened(row)).toHaveCount(0);
  await expect(row).toContainText(m.administrators.keyReplaced.split("{date}")[0] ?? "");
  await shareWithGrace(after);
  await expect(row).toContainText(m.administrators.shared);
  await expect(opened(row)).toBeVisible();
  await expect(page.getByTestId("unconfirmed-key")).toBeHidden();
});

test("records the key events in the audit log, without any secret", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  const table = page.getByTestId("audit-log");
  const row = (action: string) => table.locator(`tr[data-action="${action}"]`);
  await expect(row("account_key_created")).toHaveCount(2);
  await expect(row("master_key_created")).toContainText(m.audit.actions.masterKeyCreatedKept);
  await expect(row("master_key_kept")).toHaveCount(2);
  // Shared twice with Grace: with her first key, then with the one that replaced it.
  await expect(row("keys_shared")).toHaveCount(2);
  await expect(row("keys_shared").first()).toContainText(format(m.audit.actions.keysShared, { name: "Grace Hopper" }));
  await expect(row("account_key_reset")).toContainText(m.audit.actions.accountKeyReset);
  await expect(row("platform_key_handed_over")).toHaveCount(2);
  await expect(row("keys_unlocked").first()).toBeVisible();
  const content = await page.content();
  for (const secret of [PLATFORM_KEY, STORAGE_SECRET, WEBHOOK, PASSPHRASE]) {
    expect(content).not.toContain(secret);
  }
});

test("refuses a panel address that Pitrus never calls, and one reached in clear over the Internet", async () => {
  await openSettings(page);
  const access = page.locator("#access");
  const panel = access.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" }));
  await expect(access).toContainText(
    format(m.settings.panelHint, { platform: "Dokploy", address: "http://dokploy:3000" }),
  );
  for (const [address, refusal] of [
    ["http://169.254.169.254", m.errors.outbound_address_refused],
    ["http://203.0.113.5:3000", m.errors.outbound_address_in_clear],
  ] as const) {
    await panel.fill(address);
    await access.getByRole("button", { name: m.settings.saveAccess }).click();
    await expect(page.getByText(refusal)).toBeVisible();
  }
  // The sealed key stays: nothing was saved.
  await page.reload();
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);
});

test("shows the agents and the protected databases, none before the first protection", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await expect(page.getByRole("heading", { name: m.databases.title, level: 1 })).toBeVisible();
  await expect(page.getByText(m.databases.noneTitle, { exact: true })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.agents }).click();
  await expect(page.getByRole("heading", { name: m.agents.title, level: 1 })).toBeVisible();
  await expect(page.getByText(m.agents.empty)).toBeVisible();
  await expectAccessible(page);
});

test("removes an administrator who leaves, then says what they could open", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.administrators }).click();
  // One's own account is removed by another administrator only.
  await expect(page.getByTestId("remove-Ada Lovelace")).toHaveCount(0);
  await page.getByTestId("remove-Grace Hopper").getByRole("button").click();
  await page.getByRole("menuitem", { name: format(m.administrators.removeOne, { name: "Grace Hopper" }) }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(format(m.administrators.removeTitle, { name: "Grace Hopper" }));
  const confirm = dialog.getByRole("button", { name: m.administrators.removeConfirm });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(format(m.kit.typeToConfirm, { name: "Grace Hopper" })).fill(" Grace Hopper ");
  // The server checks the name as typed, not the one the page knows.
  const sent = page.waitForRequest(
    (request) => request.method() === "DELETE" && request.url().includes("/api/accounts/"),
  );
  await confirm.click();
  expect((await sent).postDataJSON()).toEqual({ name: "Grace Hopper" });
  const removed = page.getByTestId("removed-administrator");
  await expect(removed).toContainText(format(m.administrators.removedTitle, { name: "Grace Hopper" }));
  await expect(removed).toContainText(m.administrators.removedMasterKey);
  await expect(removed).toContainText(format(m.administrators.removedPlatformKey, { platform: "Dokploy" }));
  await expect(page.getByTestId("administrator-Grace Hopper")).toHaveCount(0);
  // The dialog fades out first: its overlay would dim the page under the check of the contrasts.
  await expect(dialog).toBeHidden();
  await expectAccessible(page);

  await guest.reload();
  await expect(guest.getByRole("heading", { name: m.signIn.title })).toBeVisible();
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  await expect(page.getByTestId("audit-log").locator('tr[data-action="account_removed"]')).toContainText(
    format(m.audit.actions.accountRemoved, { name: "Grace Hopper" }),
  );
});

test("sent neither the output of PRF, nor a passphrase, nor a private key, and each secret once to its place", () => {
  expect(sent.length).toBeGreaterThan(20);
  for (const { path, body } of sent) {
    expect(body, path).not.toMatch(/"results"/u);
    expect(body, path).not.toContain(PASSPHRASE);
    expect(body, path).not.toMatch(/AGE-SECRET-KEY/iu);
  }
  const carrying = (secret: string) => sent.filter(({ body }) => body.includes(secret)).map(({ path }) => path);
  // The platform's key goes once with its sealed copies, to be tried before they are kept (docs/adr/0057).
  expect(carrying(PLATFORM_KEY)).toEqual([
    "POST /api/keys/platform-key",
    "POST /api/platform-key/handover",
    "POST /api/platform-key/handover",
  ]);
  // The first visit's, then the attempt the server refused for its region, then the one it saved.
  expect(carrying(STORAGE_SECRET)).toEqual(Array.from({ length: 3 }, () => "PUT /api/settings/storage"));
  expect(carrying(WEBHOOK)).toEqual(["PUT /api/settings/alert-channel"]);
  // The unlocks went through the server's ceremony, with an assertion.
  expect(sent.filter(({ path }) => path === "POST /api/keys/unlock/verify").length).toBeGreaterThanOrEqual(4);
});

test("ran without an error in the console", () => {
  expect(problems).toEqual([]);
});
