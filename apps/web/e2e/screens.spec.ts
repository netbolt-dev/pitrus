import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { addAuthenticator } from "./authenticator.ts";
import { expectComplete } from "./completeness.ts";
import { languageOf, PLATFORM_KEY, portOf, SETUP_TOKEN } from "./settings.ts";
import {
  chooseFiveMinutesAgo,
  chooseInRowMenu,
  confirmProtection,
  finishRescueFile,
  goStrict,
  saveVisitPlatform,
  saveVisitStorage,
  skipAlerts,
} from "./steps.ts";

// Each screen of the interface, and its dialogs, in each of its languages (docs/adr/0043): no text left in English
// or shown by its key, and none past its place. Against the development entry of the server (apps/server/src/e2e.ts):
// a fake platform, a bucket in memory, a fake agent. The journeys themselves are proven by the other suites, in
// English and in French; this one only goes through them to reach each screen.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr, es };

/** What a check finds when each reason that makes a copy back impossible is there at once. */
const IMPOSSIBLE = {
  onlyRestored: ["reports"],
  onlyOriginal: ["archive"],
  space: { freeBytes: 1_073_741_824, neededBytes: 5_368_709_120 },
  locks: { needed: 9000, available: 6400 },
  missingRoles: ["app_reader"],
  outdatedTool: { name: "pg_dump", release: "17.2", needed: "17.6" },
  addOnVersions: {
    name: "TimescaleDB",
    created: "2.32.3",
    update: "ALTER EXTENSION timescaledb UPDATE",
    databases: [
      { name: "app", restored: "2.17.2", original: "2.17.2" },
      { name: "postgres", restored: "2.17.2" },
    ],
  },
};

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
const problems: string[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  ada = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
    acceptDownloads: true,
  });
  page = await ada.newPage();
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

/** Takes the procedure on the page to its end, agreeing to its notices and doing the steps asked of the person. */
async function runUntilFinished(): Promise<void> {
  await expect(async () => {
    const state = page.getByTestId("procedure-state");
    if ((await state.textContent()) === m.procedure.stateFinished) return;
    const act = page.getByTestId("act");
    if (await act.isVisible()) {
      await page.getByTestId("act-done").click({ timeout: 2000 });
    } else if ((await state.textContent()) === m.procedure.stateUnconfirmed) {
      await page.getByLabel(m.procedure.agree).check({ timeout: 2000 });
      await page.getByTestId("procedure-run").click({ timeout: 2000 });
    } else {
      await page.getByTestId("procedure-run").click({ timeout: 2000 });
    }
    await expect(state).toHaveText(m.procedure.stateFinished, { timeout: 1500 });
  }).toPass({ timeout: 45_000 });
}

// The steps themselves are in visit.spec.ts, with each way to sign in and on a phone.
test("the restore of an installation, a setup refused, and what follows the first visit", async () => {
  await page.goto("/setup/restore");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expectComplete(page, m, "the restore of an installation");

  await page.goto("/setup/account");
  await page.getByLabel(m.setup.tokenLabel, { exact: true }).fill("wrong-token-0123456789abcdefghijklmnopqrstuv");
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await expect(page.getByText(m.errors.invalid_setup_token)).toBeVisible();
  await expectComplete(page, m, "the setup, refused");
  await page.getByLabel(m.setup.tokenLabel, { exact: true }).fill(SETUP_TOKEN);
  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await saveVisitStorage(page, m);
  await saveVisitPlatform(page, m, "manual");
  await finishRescueFile(page, m);
  await skipAlerts(page, m);
  await expectComplete(page, m, "the overview, before any database");
  await goStrict(page, m);
});

test("the settings, after the visit then changed, with the platform key handed over", async () => {
  await page.goto("/settings");
  await expect(page.getByLabel(m.settings.endpoint, { exact: true })).toBeVisible();
  await expectComplete(page, m, "the settings, after the visit");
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
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);
  await access.getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  await expect(page.getByTestId("platform-key-held")).not.toHaveText(m.settings.notHeld);
  await expectComplete(page, m, "the settings, filled");
  await page.getByTestId("retention").getByRole("button", { name: m.retention.rulesTitle, exact: true }).click();
  await expectComplete(page, m, "the rules to set in the bucket, unfolded");
});

test("the databases, protected: the agent installed, then the protection", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await expect(page.getByTestId("platform-databases").locator("[data-platform-database]")).toHaveCount(3);
  await expectComplete(page, m, "the databases, none protected");
  await page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="orders"]')
    .getByRole("link", { name: m.databases.protect })
    .click();
  await expect(page.getByText(m.protect.agentWithProtection)).toBeVisible();
  await page.getByRole("button", { name: m.protect.agentOptions }).click();
  await expectComplete(page, m, "the protection, without an agent");
  await page.getByRole("button", { name: m.protect.submit }).click();
  await expect(page.getByRole("dialog").getByTestId("protect-confirm")).toBeVisible();
  await expectComplete(page, m, "the confirmation of a protection");
  await page.getByRole("dialog").getByTestId("protect-confirm").click();

  await expect(page.getByText(m.procedure.kindInstall, { exact: true })).toBeVisible();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateWaiting, { timeout: 15_000 });
  await expectComplete(page, m, "the installation of an agent, waiting for it");
  await runUntilFinished();
  await expectComplete(page, m, "the installation of an agent, finished");

  // The protection asked with it left for later: its page is opened again from the databases.
  await page.goto("/databases");
  await page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="orders"]')
    .getByRole("link", { name: m.databases.protect })
    .click();
  await expect(page.getByText(m.protect.agentReady)).toBeVisible();
  await expectComplete(page, m, "the protection, with an agent");

  // Each risk to a restore, with its own remedy: the image the database runs, or how it starts. The scene's databases
  // run neither, so the check's answer is changed on its way to the screen.
  for (const risk of ["unreadable-image", "unreadable-startup"] as const) {
    let engine = "";
    await page.route("**/api/platform/databases/*", async (route) => {
      const response = await route.fetch();
      const check = (await response.json()) as { engineName: string };
      engine = check.engineName;
      await route.fulfill({ response, json: { ...check, restoreRisk: risk } });
    });
    await page.reload();
    const banner = page.getByTestId("restore-risk");
    await expect(banner).toBeVisible();
    await expect(banner).toHaveText(
      risk === "unreadable-image" ? format(m.protect.restoreRiskImage, { engine }) : m.protect.restoreRisk,
    );
    await expectComplete(page, m, `the protection, a restore that waits for ${risk}`);
    await page.unroute("**/api/platform/databases/*");
  }
  await page.reload();
  await expect(page.getByText(m.protect.agentReady)).toBeVisible();
  await expect(page.getByTestId("restore-risk")).toHaveCount(0);
  // The start on arrival held back: the procedure's page as a person who comes back to it sees it, its restart to
  // agree to there.
  const runs = /\/api\/procedures\/[^/]+\/run$/u;
  await page.route(runs, (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: '{"code":"agent_busy"}' }),
  );
  await confirmProtection(page, m);
  await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateReady, { timeout: 15_000 });
  await page.unroute(runs);
  await page.reload();
  await expectComplete(page, m, "the protection, ready");
  await page.getByTestId("procedure-run").click();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateUnconfirmed, { timeout: 15_000 });
  await expectComplete(page, m, "the protection, its restart to agree to");
  await runUntilFinished();
  await expectComplete(page, m, "the protection, finished");
});

test("the restore of a database to a minute, and the restored database", async () => {
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(page.getByTestId("databases").getByText(m.databases.stateProtected, { exact: true })).toBeVisible();
  await expectComplete(page, m, "the databases, one protected");
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await expect(page.getByRole("heading", { name: format(m.restoreDatabase.title, { name: "orders" }) })).toBeVisible();
  await expect(page.getByTestId("restore-window").getByText(m.restoreDatabase.gapNote)).toHaveCount(1);
  await expectComplete(page, m, "the restore of a database");
  await chooseFiveMinutesAgo(page, m);
  await expect(page.getByRole("dialog").getByTestId("restore-confirm")).toBeVisible();
  await expectComplete(page, m, "the confirmation of a restore");
  await page.getByRole("dialog").getByTestId("restore-confirm").click();

  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 15_000 });
  await expect(page.getByTestId("restore-summary")).toBeVisible();
  await expectComplete(page, m, "the restore, finished, with its summary");

  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  const restored = page.getByTestId("restored-databases").locator("[data-restored]");
  await expect(restored.getByText(m.databases.stateRestored, { exact: true })).toBeVisible();
  await expectComplete(page, m, "the databases, with a restored one");
  const name = (await restored.getAttribute("data-restored")) ?? "";
  await chooseInRowMenu(page, m, "restored-databases", name, m.databases.discard);
  const discard = page.getByRole("alertdialog");
  await expect(discard.getByRole("heading", { name: format(m.databases.discardTitle, { name }) })).toBeVisible();
  await expectComplete(page, m, "the discard of a restored database");
  await page.keyboard.press("Escape");
  await expect(discard).toHaveCount(0);

  // The kept duration of a database's own, and what a shorter one would lose, changed on its way to the screen: the
  // fake agent's chains are too young to lose anything.
  await chooseInRowMenu(page, m, "databases", "orders", m.databases.changeKept);
  const keeping = page.getByRole("dialog");
  await keeping.getByLabel(m.ownRetention.shorter).check();
  const days = keeping.getByLabel(m.settings.keepDays, { exact: true }).last();
  await days.fill("12");
  await days.press("Tab");
  await expect(keeping.getByTestId("erasure-delay")).toBeVisible();
  await expectComplete(page, m, "the kept duration of a database");
  const preview = "**/api/retention/databases/*/preview";
  await page.route(preview, async (route) => {
    const lostWindow = [{ start: "2026-12-01T03:02:00.000Z", end: "2026-12-14T03:02:00.000Z" }];
    const lost = { agent: "agent", database: "db", databaseName: "orders", databasePlace: ["shop"], databaseHost: "o" };
    await route.fulfill({
      json: { confirmation: [], known: false, databases: [{ ...lost, chains: 0, lostWindow }] },
    });
  });
  await keeping.getByTestId("next-retention").click();
  await expect(keeping.getByTestId("retention-preview")).toBeVisible();
  await expectComplete(page, m, "what a shorter kept duration would lose");
  await page.unroute(preview);
  await keeping.getByTestId("save-retention").click();
  await expect(keeping.getByTestId("rules-to-set")).toBeVisible();
  await expectComplete(page, m, "the rules a kept duration needs");
  await page.keyboard.press("Escape");
  await expect(keeping).toHaveCount(0);

  await chooseInRowMenu(page, m, "databases", "orders", m.databases.deactivate);
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: format(m.databases.deactivateTitle, { name: "orders" }) }),
  ).toBeVisible();
  await expectComplete(page, m, "the deactivation of a database");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the switchovers of a restored database: their menu, the repoint, the copy back and its warnings", async () => {
  const name =
    (await page.getByTestId("restored-databases").locator("[data-restored]").getAttribute("data-restored")) ?? "";
  await page.getByTestId("restored-databases").getByTestId("switch-over").click();
  await expect(page.getByRole("menuitem", { name: m.switchover.repoint })).toBeVisible();
  await expectComplete(page, m, "the switchover menu");
  await page.getByRole("menuitem", { name: m.switchover.repoint }).click();
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: format(m.switchover.repointTitle, { name }) }),
  ).toBeVisible();
  await expectComplete(page, m, "the repoint of the applications");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByTestId("restored-databases").getByTestId("switch-over").click();
  await page.getByRole("menuitem", { name: m.switchover.copyBack }).click();
  await expect(page.getByText(m.procedure.kindCopyBackCheck, { exact: true })).toBeVisible();
  await expectComplete(page, m, "the check of a copy back, ready");
  await page.getByTestId("procedure-run").click();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 15_000 });
  await expect(page.getByTestId("copy-back-check")).toBeVisible();
  await expectComplete(page, m, "the check of a copy back, with what it found");

  // The same check, had it found all that makes a copy back impossible: each reason with its remedy, and no copy back.
  const read = /\/api\/procedures\/[^/]+$/u;
  await page.route(read, async (route) => {
    const response = await route.fetch();
    const procedure = (await response.json()) as { detail: { check: object } };
    const check = { ...procedure.detail.check, ...IMPOSSIBLE };
    await route.fulfill({ response, json: { ...procedure, detail: { ...procedure.detail, check } } });
  });
  await page.reload();
  await expect(page.getByTestId("copy-back-refused")).toBeVisible();
  await expect(page.getByTestId("copy-back-check").getByRole("listitem")).toHaveCount(6);
  await expect(page.getByTestId("copy-back")).toHaveCount(0);
  await expectComplete(page, m, "the check of a copy back, refused");
  await page.unroute(read);
  await page.reload();
  await expect(page.getByTestId("copy-back-refused")).toHaveCount(0);

  await page.getByTestId("copy-back").click();
  await expect(page.getByText(m.procedure.kindCopyBack, { exact: true })).toBeVisible();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateReady, { timeout: 15_000 });
  await page.getByTestId("procedure-run").click();
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateUnconfirmed, { timeout: 15_000 });
  await expect(page.getByTestId("switchover-warnings")).toBeVisible();
  await expectComplete(page, m, "the copy back, its warnings");
  await page.getByTestId("switchover-confirm").click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expectComplete(page, m, "the confirmation of a copy back");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("the overview, the agents, the administrators, the security, the audit log, a page that does not exist", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.overview }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  await expectComplete(page, m, "the overview");

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.agents }).click();
  await expect(page.getByTestId("agents")).toBeVisible();
  await expectComplete(page, m, "the agents");

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.administrators }).click();
  await page.getByRole("button", { name: m.administrators.invite }).click();
  await expect(page.getByTestId("invitation-link")).not.toBeEmpty();
  await expectComplete(page, m, "the administrators, with an invitation");

  await page.getByTestId("account-link").click();
  await expect(page.getByTestId("change-ways")).toBeVisible();
  await expectComplete(page, m, "the security");

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  await expect(page.getByRole("heading", { name: m.audit.title })).toBeVisible();
  await expect(page.getByTestId("audit-log").locator("tr[data-action]").first()).toBeVisible();
  await expectComplete(page, m, "the audit log");

  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: m.notFound.title, level: 1 })).toBeVisible();
  await expectComplete(page, m, "a page that does not exist");
});

test("the invitation, and the sign-in", async ({ browser }, testInfo) => {
  await page.goto("/administrators");
  await page.getByRole("button", { name: m.administrators.invite }).click();
  const link = (await page.getByTestId("invitation-link").textContent()) ?? "";
  const guestContext = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
  });
  const guest = await guestContext.newPage();
  await guest.goto(link);
  await expect(guest.getByRole("heading", { name: m.visit.account.guestTitle })).toBeVisible();
  await expectComplete(guest, m, "the invitation");
  await addAuthenticator(guest, { prf: false });
  await guest.getByLabel(m.setup.nameLabel).fill("Grace Hopper");
  await guest.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await expect(guest.getByRole("heading", { name: m.visit.backupPassword.title })).toBeVisible();
  await expectComplete(guest, m, "the password of the backups");
  const words = guest.getByTestId("backup-password");
  await words.getByLabel(m.visit.backupPassword.label, { exact: true }).fill("correct horse battery staple");
  await words.getByLabel(m.visit.account.again, { exact: true }).fill("correct horse battery staple");
  await words.getByRole("button", { name: m.visit.continue }).click();
  await expect(guest.getByRole("heading", { name: m.visit.codes.title })).toBeVisible();
  await expect(guest.getByTestId("own-fingerprint")).toBeVisible();
  await expectComplete(guest, m, "the recovery codes of an invited administrator");
  await guestContext.close();

  await page.getByRole("button", { name: m.nav.signOut }).click();
  await expect(page.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
  await expectComplete(page, m, "the sign-in");
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
});

test("manual mode: the settings, a database entered by hand, and a step to apply on the platform", async () => {
  await page.goto("/settings");
  const access = page.locator("#access");
  await access.getByLabel(m.settings.modeManual).check();
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await expect(access.getByText(m.settings.saved)).toBeVisible();
  await expectComplete(page, m, "the settings, in manual mode");

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await page.getByRole("link", { name: m.databases.addManual }).click();
  await expect(page.getByRole("heading", { name: m.manual.title })).toBeVisible();
  await expectComplete(page, m, "a database entered by hand");
  const form = page.getByTestId("manual-details");
  await form.getByLabel(m.manual.name, { exact: true }).fill("ledger");
  await form.getByLabel(m.manual.ref).fill("database-ledger");
  await form.getByLabel(m.manual.image).fill("fake-database:1");
  await form.getByLabel(m.manual.server, { exact: true }).fill("north");
  await form.getByLabel(m.manual.host).fill("ledger");
  await form.getByLabel(m.manual.mainUser).fill("main");
  await form.getByLabel(m.manual.dataPath).fill("/data");
  await form.getByLabel(m.manual.dataVolume).fill("ledger-data");
  await form.getByRole("button", { name: m.manual.check }).click();

  await expect(page.getByRole("heading", { name: format(m.protect.title, { name: "ledger" }) })).toBeVisible();
  await page.getByRole("button", { name: m.protect.install }).click();
  await expect(page.getByText(m.procedure.kindInstall, { exact: true })).toBeVisible();
  await expect(page.getByTestId("instruction").getByText(m.platform.dokploy.deployAgent)).toBeVisible();
  // The fake platform names each setting of the agent by its variable, `settings.PITRUS_...`, a value the screen
  // shows as it is, wider than its column; the platforms themselves give the settings in the agent's compose file.
  await expectComplete(page, m, "a step to apply on the platform", ['[data-testid="instruction-values"] dt']);
});

test("ran without an error in the console", () => {
  expect(problems).toEqual([]);
});
