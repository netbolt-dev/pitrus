import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { ageStreamEncryption } from "@pitrus/core";

import { rescueFile } from "../src/keys/master-key-file.ts";
import { addAuthenticator, withholdPrf } from "./authenticator.ts";
import { languageOf, portOf } from "./settings.ts";
import {
  askedOnceLeft,
  cancelPassphraseOver,
  chooseInRowMenu,
  expectPassphraseInFront,
  firstVisit,
  handKeyOver,
  protectNext,
  setPassphrase,
} from "./steps.ts";

// The procedures of S16 (docs/adr/0027), against the development entry of the server (apps/server/src/e2e.ts): a fake
// platform with two databases, a bucket in memory, and a fake agent that writes its signed state. An agent installed
// from the page of a database, its key made in the browser; the database protected, one confirmation for both; then
// deactivated. No request carries the agent's key in clear but the one that hands it over for the procedure. Between
// the two, the database is restored to a minute of its window and the restored database discarded (docs/adr/0033).
// All of it at the strict level (docs/adr/0054), where each gesture asks for a passkey: simple.spec.ts plays the other.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };
const PASSPHRASE = "correct horse battery staple";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
let masterKeyFile = "";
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
 * Has the procedure look again until the agent's state shows what it waits for: the fake agent writes every half
 * second, and the page itself looks again only every 15 seconds.
 */
async function resumeUntilFinished(): Promise<void> {
  await expect(async () => {
    await page.getByTestId("procedure-run").click({ timeout: 2000 });
    await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
}

test("sets up the installation: keys, storage, and the platform key handed over", async () => {
  masterKeyFile = (await firstVisit(page, m)).text;
  await handKeyOver(page, m);
});

test("warns of a release of the platform this version was not verified against, refusing nothing", async () => {
  await page.route("**/api/platform/databases", async (route) => {
    const response = await route.fetch();
    const listing = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...listing, release: { name: "v0.99.0", supported: false } } });
  });
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await expect(page.getByTestId("platform-release-unsupported")).toContainText(
    format(m.databases.releaseShort, { platform: "Dokploy", release: "v0.99.0" }),
  );
  await expect(page.getByTestId("platform-databases").locator("[data-platform-database]")).toHaveCount(3);
  await expectAccessible(page);
  await page.unroute("**/api/platform/databases");
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
});

test("asks for the master key in a window to install an agent while Pitrus does not keep it", async () => {
  const settings = () =>
    page
      .getByRole("navigation", { name: m.nav.label })
      .getByRole("link", { name: m.nav.settings, exact: true })
      .click();
  await settings();
  const section = page.locator("#master-key");
  await section.getByRole("button", { name: m.settings.stopKeeping }).click();
  await section.getByLabel(m.masterKeyInput.pasteLabel).fill(masterKeyFile);
  await section.getByRole("button", { name: m.settings.stopKeeping }).click();
  await expect(page.getByTestId("master-key-state")).toHaveText(m.settings.masterKeyNotKept);

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="orders"]')
    .getByRole("link", { name: m.databases.protect })
    .click();
  const submit = page.getByRole("button", { name: m.protect.submit });
  await submit.click();
  // The window that says what the protection does asks for the key and says why; cancelled, it installs nothing.
  const window = page.getByRole("dialog", { name: format(m.protect.title, { name: "orders" }) });
  await expect(window).toBeVisible();
  await expect(window.getByText(m.protect.masterKeyHint)).toBeVisible();
  await expectAccessible(page);
  await window.getByRole("button", { name: m.kit.cancel }).click();
  await expect(window).toHaveCount(0);
  await expect(page).toHaveURL(/\/protect$/u);
  // The key of another installation: refused, and no procedure starts.
  await submit.click();
  const other = await ageStreamEncryption.generateKeyPair();
  await window
    .getByLabel(m.masterKeyInput.pasteLabel)
    .fill(rescueFile(other, [], new Date(), { intro: "", codes: "", masterKey: "" }));
  await window.getByTestId("protect-confirm").click();
  await expect(page.getByRole("alert")).toHaveText(m.errors.wrong_master_key);
  await expect(page).toHaveURL(/\/protect$/u);
  await window.getByRole("button", { name: m.kit.cancel }).click();
  // The right key, but a passkey without PRF: cancelled, the passphrase leaves the window open with the key given.
  await setPassphrase(page, m, PASSPHRASE);
  await page.goBack();
  await withholdPrf(page);
  await submit.click();
  await window.getByLabel(m.masterKeyInput.pasteLabel).fill(masterKeyFile);
  await window.getByTestId("protect-confirm").click();
  await cancelPassphraseOver(page, m, window, "button");
  await expect(window.getByLabel(m.masterKeyInput.pasteLabel)).toHaveValue(masterKeyFile);
  await window.getByRole("button", { name: m.kit.cancel }).click();
  await expect(window).toHaveCount(0);
  await page.reload();

  // Kept again, for the gestures that follow.
  await settings();
  await section.getByRole("button", { name: m.settings.keep }).click();
  await section.getByLabel(m.masterKeyInput.fileLabel).setInputFiles({
    name: "master-key.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(masterKeyFile),
  });
  await section.getByRole("button", { name: m.settings.keep }).click();
  await expect(page.getByTestId("master-key-state")).toHaveText(m.settings.masterKeyKept);
});

test("asks for the database it was opened on, even once the person has left the page", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  const protect = page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="orders"]')
    .getByRole("link", { name: m.databases.protect });
  const reference = /\/databases\/([^/]+)\/protect$/u.exec((await protect.getAttribute("href")) ?? "")?.[1] ?? "";
  expect(await askedOnceLeft(page, m, protect)).toBe(`GET /api/platform/databases/${reference}`);
});

test("protects a database: first the agent of its server, its key made in the browser", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  const platform = page.getByTestId("platform-databases");
  await expect(platform.locator("[data-platform-database]")).toHaveCount(3);
  // The release of the platform is one this version supports: nothing is said of it.
  await expect(page.getByTestId("platform-release-unsupported")).toHaveCount(0);
  // No restored database yet: their section is left out.
  await expect(page.getByTestId("restored-databases")).toHaveCount(0);
  // Each with the server it runs on: the platform's own, shown without a name, or another by its name.
  await expect(platform.locator('[data-platform-database="orders"]')).toContainText(m.app.platformServer);
  await expect(platform.locator('[data-platform-database="archive"]')).toContainText("production");
  await expectAccessible(page);
  await platform.locator('[data-platform-database="orders"]').getByRole("link", { name: m.databases.protect }).click();

  await expect(page.getByRole("heading", { name: format(m.protect.title, { name: "orders" }) })).toBeVisible();
  await expect(page.getByText(m.protect.agentWithProtection)).toBeVisible();
  await expect(page.getByLabel(m.protect.version)).toHaveValue("1");
  // Kept for less than the others: the delay beside it is that of the duration typed.
  const delay = page.getByTestId("erasure-delay");
  await expect(delay).toContainText(format(m.retention.days, { days: "48" }));
  await page.getByLabel(m.ownRetention.protectLabel).fill("13");
  await page.getByLabel(m.ownRetention.protectLabel).press("Tab");
  await expect(delay).toContainText(format(m.retention.days, { days: "31" }));
  await expectAccessible(page);
  // One confirmation says all that happens: the agent, and the restart of the database.
  await page.getByRole("button", { name: m.protect.submit }).click();
  const dialog = page.getByRole("dialog");
  for (const text of [
    m.protect.confirmAgent,
    m.protect.confirmRestart,
    m.procedure.noticeConnectionStrings,
    m.ownRetention.protectRules,
  ]) {
    await expect(dialog.getByText(text)).toBeVisible();
  }
  await expectAccessible(page);
  await dialog.getByTestId("protect-confirm").click();

  // Confirmed there, the installation starts as its page opens.
  await expect(page.getByText(m.procedure.kindInstall, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateWaiting);
  await resumeUntilFinished();
  await expectAccessible(page);

  // The agent's key went sealed for the administrators, and in clear only to be held for the procedure.
  const install = sent.find((request) => request.path === "POST /api/agents");
  expect(install?.body).toContain("sealedCopies");
  expect(install?.body).not.toMatch(/pitrus-sign-secret-/iu);
  expect(sent.filter((request) => /pitrus-sign-secret-/iu.test(request.body)).map((request) => request.path)).toEqual([
    expect.stringMatching(/^POST \/api\/agents\/[a-z2-7]{10}\/signing-key$/u),
  ]);
});

test("goes on to the protection it was asked with, its restart agreed to once", async () => {
  // At the strict level, the protection takes a passkey of its own: a button leads to it.
  await protectNext(page, m);
  await procedureReaches(m.procedure.stateWaiting);
  // One procedure at a time on an agent: protecting another database of its server leads to the one in progress.
  const inProgress = page.url();
  await page.goto("/databases");
  await page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="billing"]')
    .getByRole("link", { name: m.databases.protect })
    .click();
  await expect(page.getByText(m.protect.agentReady)).toBeVisible();
  // The agent's service, named for its identifier, the word `agent` once.
  await expect(page.getByText(/^pitrus-agent-[a-z2-7]{10}$/u)).toBeVisible();
  await page.getByRole("button", { name: m.protect.submit }).click();
  // The agent is there: the confirmation does not speak of installing it.
  await expect(page.getByRole("dialog").getByText(m.protect.confirmAgent)).toHaveCount(0);
  await page.getByRole("dialog").getByTestId("protect-confirm").click();
  await expect(page.getByRole("alert").filter({ hasText: m.errors.agent_busy })).toBeVisible();
  await page.getByTestId("busy-procedure").click();
  await expect(page).toHaveURL(inProgress);
  await resumeUntilFinished();
  await expectAccessible(page);
  await expect(page.getByTestId("procedure-note")).toHaveText(
    format(m.procedure.noteSecretCommandInFile, { setting: "on-restore" }),
  );

  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  const row = page.getByTestId("databases").locator("[data-database]");
  await expect(row).toHaveCount(1);
  await expect(row.getByText(m.databases.stateProtected)).toBeVisible();
  await expect(row).toContainText(m.app.platformServer);
});

test("keeps the database for less than the others, from its menu, and gives the rules this takes", async () => {
  // Asked with the protection, before its agent was there.
  const kept = page.getByTestId("databases").getByTestId("kept");
  await expect(kept).toContainText(format(m.retention.days, { days: "13" }));
  await chooseInRowMenu(page, m, "databases", "orders", m.databases.changeKept);
  const dialog = page.getByRole("dialog", { name: format(m.ownRetention.title, { name: "orders" }) });
  await expect(dialog.getByLabel(m.ownRetention.shorter)).toBeChecked();
  const days = dialog.getByLabel(m.settings.keepDays, { exact: true }).last();
  await expect(days).toHaveValue("13");
  await expect(dialog.getByTestId("erasure-delay")).toContainText(format(m.retention.days, { days: "31" }));
  // Nothing to save until it changes.
  await expect(dialog.getByTestId("next-retention")).toBeDisabled();
  await days.fill("12");
  await days.press("Tab");
  await expect(dialog.getByTestId("erasure-delay")).toContainText(format(m.retention.days, { days: "30" }));
  await expectAccessible(page);
  await dialog.getByTestId("next-retention").click();
  // The fake agent's chains are an hour old: nothing is lost, and the rules are left to set.
  await expect(dialog.getByTestId("rules-to-set")).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole("link", { name: m.ownRetention.seeRules }).click();

  await expect(page.getByTestId("kept-for-less")).toContainText("orders");
  await expect(page.getByTestId("kept-for-less")).toContainText(format(m.retention.days, { days: "12" }));
  const retention = page.getByTestId("retention");
  await retention.getByRole("button", { name: m.retention.rulesTitle, exact: true }).click();
  const database = /"Prefix": "(pitrus[^"]*\/db-[a-z2-7]{12}\/)"/u;
  await expect.poll(async () => database.test((await retention.textContent()) ?? "")).toBe(true);

  // Back to the general duration: it needs no loss to be shown.
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await chooseInRowMenu(page, m, "databases", "orders", m.databases.changeKept);
  await dialog.getByLabel(m.ownRetention.general).check();
  await dialog.getByTestId("next-retention").click();
  await expect(dialog.getByTestId("rules-to-set")).toBeVisible();
  await dialog.getByRole("button", { name: m.kit.close, exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
  await expect(kept).toContainText(format(m.retention.days, { days: "30" }));
});

/** Types a local day and time, part by part, into the restore screen's picker. */
async function chooseMinute(minutesAgo: number): Promise<Date> {
  const at = new Date(Date.now() - minutesAgo * 60_000);
  const day = page.getByRole("group", { name: m.restoreDatabase.day });
  for (const [part, typed] of [
    ["month", at.getMonth() + 1],
    ["day", at.getDate()],
    ["year", at.getFullYear()],
  ] as const) {
    await day.locator(`[data-reka-date-field-segment="${part}"]`).focus();
    await page.keyboard.type(String(typed));
  }
  const time = page.getByRole("group", { name: m.restoreDatabase.time });
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type(String(at.getHours()).padStart(2, "0"));
  await time.locator('[data-reka-time-field-segment="minute"]').focus();
  await page.keyboard.type(String(at.getMinutes()).padStart(2, "0"));
  at.setSeconds(0, 0);
  return at;
}

test("restores the database to a minute of its window, confirmed in local time and in UTC", async () => {
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await expect(page.getByRole("heading", { name: format(m.restoreDatabase.title, { name: "orders" }) })).toBeVisible();
  // The fake agent wrote two chains, with ten minutes of log lost between them: the window shows the gap.
  await expect(page.getByTestId("restore-window").getByText(m.restoreDatabase.gapNote)).toHaveCount(1);
  // No minute is proposed: the latest one is often after the mistake.
  await expect(page.getByText(m.restoreDatabase.chooseMinute)).toBeVisible();
  await expect(page.getByTestId("restore-submit")).toBeDisabled();
  await expectAccessible(page);

  // A minute in the gap is refused here, before anything is planned.
  await chooseMinute(35);
  const gap = page.getByRole("alert").filter({ hasText: m.kit.gapAt.split("{")[0] ?? "" });
  await expect(gap).toBeVisible();
  await expect(page.getByTestId("restore-submit")).toBeDisabled();

  const target = await chooseMinute(20);
  await expect(gap).toHaveCount(0);
  await page.getByTestId("restore-submit").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: format(m.restoreDatabase.confirmTitle, { name: "orders" }) }),
  ).toBeVisible();
  const utc = new Intl.DateTimeFormat(languageOf(test.info().project.name).locale, {
    timeZone: "UTC",
    dateStyle: "full",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(target);
  await expect(dialog.getByTestId("restore-confirm-utc")).toHaveText(utc);
  await expect(dialog.getByTestId("restore-confirm-local")).toContainText(String(target.getDate()));
  await expectAccessible(page);
  await dialog.getByTestId("restore-confirm").click();

  // Confirmed, it starts by itself.
  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateFinished);
  // What the restored database holds, read from its summary task, and where it runs.
  const summary = page.getByTestId("restore-summary");
  await expect(summary.locator('[data-table="orders"]')).toContainText("42");
  await expect(summary.locator('[data-table="archive"]')).toContainText(m.procedure.summaryRowsUnknown);
  // The settings every restored database runs with are information, named with the value the restored one reads.
  const keptOff = page.locator('[data-bullet="kept-off"]');
  await expect(keptOff).toContainText("archive_mode = off");
  await expect(keptOff).toContainText("max_logical_replication_workers = 0");
  // The libraries come from the original, less those that start jobs: said apart, not as a setting of every copy.
  await expect(keptOff).not.toContainText("shared_preload_libraries");
  const libraries = page.locator('[data-bullet="libraries"]');
  await expect(libraries).toHaveText(format(m.procedure.summaryLibraries, { libraries: "pg_stat_statements" }));
  // The summary was read whole, from its first line: nothing says it is incomplete.
  await expect(page.getByTestId("summary-partial")).toHaveCount(0);
  await expect(
    page.getByText(format(m.procedure.openReminder, { platform: "Dokploy", database: "orders" })),
  ).toBeVisible();
  await expectAccessible(page);

  // The restore went for the minute chosen, in UTC; the chain keys were opened in the browser and handed
  // over by one request, never the master key.
  const planned = sent.find((request) => request.path === "POST /api/restores");
  expect(JSON.parse(planned?.body ?? "{}")).toMatchObject({ target: target.toISOString() });
  expect(sent.filter((request) => request.body.includes("AGE-SECRET-KEY-")).map((request) => request.path)).toEqual([
    expect.stringMatching(/^POST \/api\/procedures\/[a-z0-9]+\/chain-keys$/u),
  ]);
});

test("keeps the restored database longer, then discards it once its name is typed", async () => {
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  const restored = page.getByTestId("restored-databases").locator("[data-restored]");
  await expect(restored).toHaveCount(1);
  await expect(restored.getByText(m.databases.stateRestored, { exact: true })).toBeVisible();
  const name = (await restored.getAttribute("data-restored")) ?? "";
  await chooseInRowMenu(page, m, "restored-databases", name, m.databases.keepLonger);
  await expect(page.getByRole("alert")).toHaveCount(0);

  await chooseInRowMenu(page, m, "restored-databases", name, m.databases.discard);
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: format(m.databases.discardTitle, { name }) })).toBeVisible();
  const confirm = dialog.getByRole("button", { name: m.databases.discardConfirm });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox").fill(name);
  await expectAccessible(page);
  await confirm.click();

  await expect(page.getByText(m.procedure.kindDiscard, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateFinished);
  await expect(page.getByText(m.procedure.discardDone)).toBeVisible();
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(page.getByTestId("restored-databases")).toHaveCount(0);
  await expect(page.getByTestId("databases").getByText(m.databases.stateProtected, { exact: true })).toBeVisible();
});

test("asks for the passphrase in front of the confirmation of a restore, on a computer and on a phone", async () => {
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await expect(page.getByTestId("restore-form")).toBeVisible();
  await withholdPrf(page);
  // A restore refused is enough: the journey above went through a whole one.
  await page.route("**/api/restores", (route) => route.fulfill({ status: 409, json: { code: "agent_busy" } }));
  const confirmation = page.getByRole("dialog", { name: format(m.restoreDatabase.confirmTitle, { name: "orders" }) });
  const unlock = page.getByRole("dialog", { name: m.unlock.title });
  const computer = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.locator(".ui-datetime .ui-chip").first().click();
  for (const [size, how] of [
    [computer, "Escape"],
    [{ width: 390, height: 844 }, "button"],
  ] as const) {
    await page.setViewportSize(size);
    await page.getByTestId("restore-submit").click();
    await confirmation.getByTestId("restore-confirm").click();
    await cancelPassphraseOver(page, m, confirmation, how);
    await expectAccessible(page);
    // Asked for again from the same window, it stays in front when the screen turns; typed, the unlock goes on.
    await confirmation.getByTestId("restore-confirm").click();
    await expectPassphraseInFront(page, m);
    await page.setViewportSize({ width: size.height, height: size.width });
    await expectPassphraseInFront(page, m);
    await unlock.getByLabel(m.unlock.label).fill(PASSPHRASE);
    await unlock.getByLabel(m.unlock.label).press("Enter");
    await expect(page.getByRole("alert")).toContainText(m.errors.agent_busy);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await page.setViewportSize(computer);
  await page.unroute("**/api/restores");
  await page.goto("/databases");
});

test("deactivates the database, keeping its settings", async () => {
  await chooseInRowMenu(page, m, "databases", "orders", m.databases.deactivate);
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: format(m.databases.deactivateTitle, { name: "orders" }) }),
  ).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: m.databases.deactivateConfirm }).click();

  await expect(page.getByText(m.procedure.kindDeactivate, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateWaiting);
  // The page checks the wait by itself, without a key and without a click, and the procedure goes on once it is over.
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 25_000 });
  expect(sent.filter((request) => request.path.endsWith("/run")).map((request) => request.body)).toContain(
    '{"acknowledged":false,"automatic":true}',
  );

  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(page.getByTestId("databases").getByText(m.databases.stateAbandoned)).toBeVisible();
  expect(problems).toEqual([]);
});
