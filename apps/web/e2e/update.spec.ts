import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { expectComplete } from "./completeness.ts";
import { languageOf, portOf } from "./settings.ts";
import {
  confirmProtection,
  createFirstAccount,
  finishRescueFile,
  goStrict,
  handKeyOver,
  saveVisitPlatform,
  saveVisitStorage,
  skipAlerts,
} from "./steps.ts";

// The update of Pitrus from its interface (docs/adr/0058), in every language, against the development entry of the
// server (apps/server/src/e2e.ts, PITRUS_E2E_SCENE=updates): version 1.3.0 waits. Asked a first time, the platform does
// not see the service of Pitrus; a second time, its deployment fails; then the server really stops, and starts again in
// the new version, which the page opens again on. At the simple level of a new installation (docs/adr/0054), then at the
// strict one for the update that goes well.
//
// Then the update of an agent (docs/adr/0059), installed before that of Pitrus: its new version does not take over, and
// the person goes back to the former one; a second time, by hand, it does.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr, es };
const NEWER = "1.3.0";
const FORMER = "1.2.0";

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
    // The requests refused on purpose, and those sent while the server is replaced.
    if (
      message.type() === "error" &&
      !/status of 40[0139]|ERR_CONNECTION_(?:REFUSED|RESET)|ERR_EMPTY_RESPONSE/u.test(message.text())
    ) {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await addAuthenticator(page, { prf: true });
  await createFirstAccount(page, m);
  await saveVisitStorage(page, m);
  await saveVisitPlatform(page, m);
  await finishRescueFile(page, m);
  await skipAlerts(page, m);
});

test.afterAll(async () => {
  await ada.close();
});

test("the settings lead to the version, whose page looks for a newer one, then every page tells of it", async () => {
  await page.goto("/settings");
  const section = page.locator("#version");
  await expect(section.getByRole("heading", { name: m.update.title })).toBeVisible();
  await section.getByRole("link", { name: m.update.open }).click();
  const offered = page.getByTestId("update-offered");
  await expect(offered.getByRole("heading", { name: format(m.update.offered, { version: NEWER }) })).toBeVisible();
  await expect(page.getByTestId("update-current")).toHaveText(FORMER);
  await expect(offered.getByRole("link", { name: m.update.notes })).toHaveAttribute(
    "href",
    `https://github.com/netbolt-dev/pitrus/releases/tag/v${NEWER}`,
  );
  await expect(page.getByTestId("update-by-hand")).toHaveCount(0);
  await expectAccessible(page);
  await expectComplete(page, m, "the version, with a newer one");

  await page.goto("/databases");
  const notice = page.getByTestId("update-notice");
  await expect(notice).toContainText(m.update.available);
  await expect(notice).toContainText(NEWER);
  await expectAccessible(page);
  await expectComplete(page, m, "a page that tells of a newer version");
  await notice.click();
  await expect(offered).toBeVisible();
});

test("a click looks for a newer version at once, without waiting for the server's own look", async () => {
  // As the page reads before the server has looked again: the version that runs is still the newest it knows.
  await page.route("**/api/update", async (route) => {
    const response = await route.fetch();
    const status = (await response.json()) as { latest: object };
    await route.fulfill({
      response,
      json: { ...status, latest: { ...status.latest, version: FORMER }, available: false },
    });
  });
  await page.goto("/settings/update");
  await expect(page.getByTestId("update-none")).toContainText(m.update.upToDate);
  await expect(page.getByTestId("update-offered")).toHaveCount(0);
  await page.getByRole("button", { name: m.update.check }).click();
  await expect(page.getByTestId("update-offered")).toContainText(format(m.update.offered, { version: NEWER }));
  await expect(page.getByTestId("update-notice")).toContainText(NEWER);
  await page.unroute("**/api/update");
});

test("on a phone, the menu tells of it, and the page sends to a computer", async () => {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: m.nav.menu }).click();
  // By its role: the menu of a computer, hidden here, holds the same notice.
  const notice = page.getByRole("link", { name: m.update.available });
  await expect(notice).toBeVisible();
  await expectComplete(page, m, "the menu of a phone, with a newer version");
  await notice.click();
  await expect(page.getByTestId("update-on-computer")).toBeVisible();
  await expect(page.getByTestId("update-start")).toHaveCount(0);
  await expectComplete(page, m, "the version on a phone");
  if (size !== null) await page.setViewportSize(size);
});

test("by hand, the page gives the steps and the line to paste, without a button", async () => {
  await page.route("**/api/update", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), access: "manual" } });
  });
  await page.goto("/settings/update");
  const byHand = page.getByTestId("update-by-hand");
  await expect(byHand.getByRole("listitem")).toHaveCount(3);
  await expect(byHand).toContainText(`image: registry.example.invalid/pitrus/pitrus-server:${NEWER}@sha256:`);
  await expect(page.getByTestId("update-start")).toHaveCount(0);
  await expectAccessible(page);
  await expectComplete(page, m, "the version, by hand");
  await page.unroute("**/api/update");
});

test("with a disposable key the server lacks, the page sends to hand one over", async () => {
  await page.route("**/api/update", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), access: "disposable" } });
  });
  await page.route("**/api/platform-key", (route) =>
    route.fulfill({ json: { held: false, mode: "disposable", expiresAt: null } }),
  );
  await page.goto("/settings/update");
  await expect(page.getByTestId("update-key-missing")).toBeVisible();
  await expect(page.getByTestId("update-start")).toBeDisabled();
  await expectComplete(page, m, "the version, without a disposable key");
  await page.unroute("**/api/update");
  await page.unroute("**/api/platform-key");
});

test("without access to the service of Pitrus, the page says how to give it, and the steps by hand", async () => {
  await page.goto("/settings/update");
  await page.getByTestId("update-start").click();
  await expect(page.getByText(m.errors.update_service_unseen)).toBeVisible();
  await expect(page.getByTestId("update-access")).toHaveText(m.platform.dokploy.updateAccess);
  await expect(page.getByTestId("update-by-hand")).toBeVisible();
  await expectAccessible(page);
  await expectComplete(page, m, "the version, its service unseen");
});

test("an update that fails says so, the former version still there", async () => {
  await page.getByTestId("update-start").click();
  await expect(page.getByTestId("update-running")).toContainText(format(m.update.running, { version: NEWER }));
  await expectComplete(page, m, "an update under way");
  const unfinished = page.getByTestId("update-unfinished");
  await expect(unfinished).toContainText(format(m.update.unfinished, { version: NEWER }), { timeout: 15_000 });
  await expect(unfinished).toContainText(format(m.update.failedText, { version: FORMER, platform: "Dokploy" }));
  await expect(page.getByTestId("update-current")).toHaveText(FORMER);
  await expectAccessible(page);
  await expectComplete(page, m, "an update that failed");
});

test("an agent installed now runs the version of this Pitrus, and nothing says it is behind", async () => {
  test.setTimeout(120_000);
  await page.goto("/databases");
  await page
    .getByTestId("platform-databases")
    .locator('[data-platform-database="orders"]')
    .getByRole("link", { name: m.databases.protect })
    .click();
  await confirmProtection(page, m);
  await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 40_000 });
  await page.goto("/agents");
  await expect(page.getByTestId("agents")).toContainText(FORMER);
  await expect(page.getByTestId("agent-update")).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
  await expect(page.getByTestId("agents-behind")).toHaveCount(0);
});

test("an update that goes well opens the page again on the new version, still signed in", async () => {
  await goStrict(page, m);
  await page.goto("/settings/update");
  await page.getByTestId("update-start").click();
  await expect(page.getByTestId("update-running")).toBeVisible();
  await expect(page.getByTestId("update-none")).toContainText(m.update.upToDate, { timeout: 30_000 });
  await expect(page.getByTestId("update-current")).toHaveText(NEWER);
  await expect(page.getByTestId("update-notice")).toHaveCount(0);
  await expectAccessible(page);
  await expectComplete(page, m, "the version, up to date");

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  const log = page.getByTestId("audit-log");
  await expect(log.locator('tr[data-action="update_started"]')).toHaveCount(2);
  await expect(log.locator('tr[data-action="update_failed"]')).toHaveCount(1);
  await expect(log).toContainText(format(m.audit.actions.updateStarted, { from: FORMER, to: NEWER }));
  await expectComplete(page, m, "the audit log of an update");
});

/** The procedure on the page reaches a state, the keys it lacks at the strict level given with the passkey. */
async function reaches(text: string): Promise<void> {
  const keys = [m.settings.unlockAndHandOver, m.procedure.signingKey];
  await expect(async () => {
    for (const name of keys) {
      const button = page.getByRole("button", { name, exact: true }).and(page.locator(":enabled"));
      if (await button.isVisible()) await button.click({ timeout: 2_000 });
    }
    await expect(page.getByTestId("procedure-state")).toHaveText(text, { timeout: 1_000 });
  }).toPass({ timeout: 45_000 });
}

/** Asks for the update of the agent, and confirms it. */
async function updateAgent(): Promise<void> {
  await page.goto("/agents");
  await page.getByTestId("agent-update").getByRole("button", { name: m.agents.updateAction }).click();
  await page.getByTestId("agent-update-confirm").click();
  await expect(page.getByText(m.procedure.kindUpdateAgent, { exact: true })).toBeVisible();
}

test("the agents already installed are then behind: the version and the overview say so", async () => {
  await page.goto("/settings/update");
  const behind = page.getByTestId("agents-behind");
  await expect(behind).toContainText(m.update.agentsBehindOne);
  await expectAccessible(page);
  await expectComplete(page, m, "the version, an agent behind");
  await page.goto("/");
  await expect(behind).toContainText(m.update.agentsBehindOne);
  await expectComplete(page, m, "the overview, an agent behind");
  await behind.getByRole("link", { name: m.update.agentsAction }).click();

  const row = page.getByTestId("agents").locator("[data-agent]");
  await expect(row).toContainText(FORMER);
  await expect(row.getByTestId("agent-update")).toContainText(format(m.agents.updateTo, { version: NEWER }));
  // The pointer, left where the link was, may be over the row, whose colours are then others.
  await page.mouse.move(0, 0);
  await expectAccessible(page);
  await expectComplete(page, m, "the agents, one behind");

  // On a phone, the page only tells of it. The places of its texts are not checked there: its table is wider than a
  // phone, whatever the version of its agents.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("agent-update-on-computer")).toBeVisible();
  await expect(page.getByRole("button", { name: m.agents.updateAction, exact: true })).toHaveCount(0);
  if (size !== null) await page.setViewportSize(size);
});

test("the update of an agent says what it does, and what makes another moment better", async () => {
  // The server has just started again: its first round of the monitoring comes later.
  await page.goto("/");
  await page.getByRole("button", { name: m.monitoring.checkNow }).click();
  await expect(page.getByText("orders").first()).toBeVisible();
  // As the monitoring would find an agent that stopped before its first full backup, its database holding its log.
  await page.route("**/api/monitoring", async (route) => {
    const response = await route.fetch();
    const found = (await response.json()) as { agents: { databases: object[] }[] };
    const agents = found.agents.map((agent) => ({
      ...agent,
      silent: true,
      databases: agent.databases.map((database) => ({
        ...database,
        latestFullBackup: null,
        warnings: ["log-retained"],
      })),
    }));
    await route.fulfill({ response, json: { ...found, agents } });
  });
  await page.goto("/agents");
  await page.getByTestId("agent-update").getByRole("button", { name: m.agents.updateAction }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(format(m.agents.updateIntro, { from: FORMER, to: NEWER }));
  await expect(dialog).toContainText(format(m.agents.updateSilent, { platform: "Dokploy" }));
  await expect(dialog).toContainText(format(m.agents.updateLogRetained, { names: "orders" }));
  await expect(dialog).toContainText(format(m.agents.updateFirstBackup, { names: "orders" }));
  // It warns, and never refuses.
  await expect(page.getByTestId("agent-update-confirm")).toBeEnabled();
  await expectAccessible(page);
  await expectComplete(page, m, "the confirmation of an agent's update");
  await dialog.getByRole("button", { name: m.kit.cancel }).click();
  await page.unroute("**/api/monitoring");
});

test("a new version of the agent that does not take over is waited for, then taken back", async () => {
  test.setTimeout(150_000);
  // The server that started again forgot the key: at the strict level, the person hands it over.
  await handKeyOver(page, m);
  await updateAgent();
  await reaches(m.procedure.stateWaiting);
  const waiting = page.getByTestId("agent-waiting");
  await expect(waiting).toContainText(m.procedure.waitingNewTitle);
  await expectAccessible(page);
  await expectComplete(page, m, "an agent's update, waited for");
  const procedure = page.url();
  await page.goto("/agents");
  await page.getByTestId("agent-updating").click();
  await expect(page).toHaveURL(procedure);

  // Six minutes later: the way back comes first.
  await page.route("**/api/procedures/*", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const shown = (await response.json()) as object;
    return route.fulfill({ response, json: { ...shown, updatedAt: new Date(Date.now() - 360_000).toISOString() } });
  });
  await page.reload();
  await expect(waiting).toContainText(m.procedure.lateTitle);
  await expect(waiting).toContainText(format(m.procedure.lateNew, { version: FORMER, platform: "Dokploy" }));
  await expectAccessible(page);
  await expectComplete(page, m, "an agent's update, late");
  await page.unroute("**/api/procedures/*");

  await page.getByTestId("go-back").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(format(m.procedure.goBackIntro, { version: FORMER, platform: "Dokploy" }));
  await expectAccessible(page);
  await expectComplete(page, m, "the confirmation of the way back");
  await dialog.getByRole("button", { name: m.procedure.goBackConfirm, exact: true }).click();
  await expect(page.getByText(format(m.procedure.wentBackTitle, { version: FORMER }))).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateWentBack);
  await expectAccessible(page);
  await expectComplete(page, m, "an agent back in its former version");

  await page.getByRole("link", { name: m.procedure.toAgents }).click();
  await expect(page.getByTestId("agents").locator("[data-agent]")).toContainText(FORMER);
  await expect(page.getByTestId("agent-update")).toBeVisible();
});

test("by hand, the agent's service is changed, never created again, and the new version takes over", async () => {
  test.setTimeout(120_000);
  await page.goto("/settings");
  const access = page.locator("#access");
  await access.getByLabel(m.settings.modeManual).check();
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await expect(access.getByRole("status").filter({ hasText: m.settings.saved })).toBeVisible();

  await updateAgent();
  const instruction = page.getByTestId("instruction");
  await reaches(m.procedure.stateAwaitingPerson);
  await expect(instruction).toContainText(m.platform.dokploy.replaceAgent);
  await expect(page.getByTestId("instruction-values")).toContainText(/pitrus-agent-[a-z2-7]{10}/u);
  await expectAccessible(page);
  // The places of its texts are not checked: the fake platform names its settings by their raw names.
  await page.getByTestId("instruction-done").click();
  await reaches(m.procedure.stateFinished);
  await expect(page.getByText(format(m.procedure.updatedTitle, { version: NEWER }))).toBeVisible();
  await expectComplete(page, m, "an agent updated");
  await page.getByRole("link", { name: m.procedure.toAgents }).click();
  await expect(page.getByTestId("agents").locator("[data-agent]")).toContainText(NEWER);
  await expect(page.getByTestId("agent-update")).toHaveCount(0);

  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  const planned = format(m.audit.actions.procedurePlannedVersions, {
    kind: m.procedure.kindUpdateAgent.toLocaleLowerCase(),
    from: FORMER,
    to: NEWER,
  });
  await expect(page.getByTestId("audit-log").getByText(planned)).toHaveCount(2);
  await expectComplete(page, m, "the audit log of an agent's update");
});

test("ran without an error in the console", () => {
  expect(problems).toEqual([]);
});
