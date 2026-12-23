import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, portOf, SETUP_TOKEN } from "./settings.ts";
import { chooseInRowMenu, finishKeySetup, finishMasterKey } from "./steps.ts";

// The procedures of S16 in manual mode (docs/adr/0027), against the development entry of the server: Pitrus does not
// read the platform, the person enters what it shows of a database, then applies each step shown and reports it. The
// main password is typed once, held for the session; the secrets of an instruction are shown on request only. Then
// the database is restored by hand, the person entering what the platform gives the restored database and pasting
// the logs of its summary task, and the restored database discarded (docs/adr/0033).

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };
const MAIN_PASSWORD = "e2e-main-password-of-orders";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let ada: BrowserContext;
let page: Page;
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

/**
 * Stands for the person: applies each step shown and reports it, the checks answering in turn, and agrees to the
 * notices, until the procedure is finished. The note task `raise`, when a check shows it, is reported to have exited
 * with 1, once.
 */
async function applyEveryStep(checks: boolean[], raise?: string): Promise<void> {
  const state = page.getByTestId("procedure-state");
  const answers = [...checks];
  let raised = raise === undefined;
  await expect(async () => {
    const instruction = page.getByTestId("instruction");
    if (await instruction.isVisible()) {
      const question = instruction.getByRole("radiogroup", { name: m.instruction.checkQuestion });
      if (await question.isVisible()) {
        const note = instruction.getByLabel(format(m.instruction.noteRaised, { task: raise ?? "" }));
        if (!raised && (await note.isVisible())) {
          await note.check({ timeout: 2000 });
          raised = true;
        }
        // Nothing is answered for the person: the step cannot be reported before they choose.
        if ((await question.getByRole("radio", { checked: true }).count()) === 0) {
          await expect(page.getByTestId("instruction-done")).toBeDisabled();
        }
        const answer = answers[0] ?? true;
        await question
          .getByRole("radio", { name: answer ? m.instruction.checkYes : m.instruction.checkNo })
          .check({ timeout: 2000 });
        answers.shift();
      }
      const reported = await instruction.getAttribute("data-step", { timeout: 2000 });
      await page.getByTestId("instruction-done").click({ timeout: 2000 });
      // Reported, the step leaves the page: the next one takes its place, or none. A check is answered once.
      await expect
        .poll(
          async () =>
            (await instruction.isVisible()) ? await instruction.getAttribute("data-step", { timeout: 500 }) : undefined,
          {
            timeout: 5000,
            intervals: [50, 100, 250],
          },
        )
        .not.toBe(reported);
    } else if ((await state.textContent()) === m.procedure.stateUnconfirmed) {
      await page.getByLabel(m.procedure.agree).check({ timeout: 2000 });
      await page.getByTestId("procedure-run").click({ timeout: 2000 });
    } else if (await page.getByTestId("procedure-run").and(page.locator(":enabled")).isVisible()) {
      await page.getByTestId("procedure-run").click({ timeout: 2000 });
    }
    await expect(page.getByRole("alert")).toHaveCount(0);
    // Read at once: a procedure not finished yet is looked at again, the next step shown in the meantime.
    expect(await state.textContent()).toBe(m.procedure.stateFinished);
  }).toPass({ timeout: 60_000, intervals: [100, 250] });
}

test("sets up the installation in manual mode", async () => {
  await page.goto("/setup");
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.setup.submit }).click();
  await expect(page.getByTestId("recovery-codes").locator("code")).toHaveCount(10);
  await page.getByLabel(m.recoveryCodes.confirm).check();
  await page.getByRole("button", { name: m.recoveryCodes.continue }).click();
  await finishKeySetup(page, m);
  await finishMasterKey(page, m);

  await page.goto("/settings");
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
  await access.getByLabel(m.settings.modeManual).check();
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await expect(access.getByText(m.settings.saved)).toBeVisible();
});

test("enters a database by hand, then installs its server's agent step by step", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.databases }).click();
  await page.getByRole("link", { name: m.databases.addManual }).click();
  await expect(page.getByRole("heading", { name: m.manual.title })).toBeVisible();
  await expectAccessible(page);
  const form = page.getByTestId("manual-details");
  // Checked empty, the form marks each field the check needs, the port aside, which has its default.
  await form.getByRole("button", { name: m.manual.check }).click();
  await expect(form.getByText(m.manual.toFill, { exact: true })).toHaveCount(6);
  await expect(form.getByRole("alert")).toHaveText(m.manual.fillEach);
  await form.getByLabel(m.manual.name, { exact: true }).fill("orders");
  await form.getByLabel(m.manual.ref).fill("database-orders");
  await form.getByLabel(m.manual.image).fill("fake-database:1");
  // The server by the name the platform shows it under, as the hint behind its disclosure says where to read it.
  await form
    .getByRole("button", { name: format(m.manual.whereOn, { platform: "Dokploy" }) })
    .nth(1)
    .click();
  await expect(form.getByText(m.platform.dokploy.serverWhere)).toBeVisible();
  await form.getByLabel(m.manual.server, { exact: true }).fill("north");
  await form.getByLabel(m.manual.host).fill("orders");
  await form.getByLabel(m.manual.mainUser).fill("main");
  await form.getByLabel(m.manual.dataPath).fill("/data");
  await form.getByLabel(m.manual.dataVolume).fill("orders-data");
  await form.getByRole("button", { name: m.manual.check }).click();

  await expect(page.getByRole("heading", { name: format(m.protect.title, { name: "orders" }) })).toBeVisible();
  await page.getByRole("button", { name: m.protect.install }).click();
  await expect(page.getByText(m.procedure.kindInstall, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();

  // The agent's service is shown to be created by hand; its environment holds secrets, shown on request only.
  const instruction = page.getByTestId("instruction");
  await expect(instruction.getByText(m.platform.dokploy.deployAgent)).toBeVisible();
  await expectAccessible(page);
  await expect(instruction.getByText(m.instruction.secret).first()).toBeVisible();
  const values = page.getByTestId("instruction-values");
  await values.getByRole("button", { name: m.instruction.show }).first().click();
  await expect(values.getByText(/^PITRUS-SIGN-SECRET-/iu)).toBeVisible();
  expect(sent.some((request) => request.path.endsWith("/secret"))).toBe(true);

  // A step no longer held for this session (its time ran out, another session resumed the procedure) is refused: the
  // page reads the procedure again, which offers to resume it.
  await page.route("**/api/procedures/*/answers", (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: '{"code":"procedure_not_waiting"}' }),
  );
  const readAgain = page.waitForRequest(
    (request) => request.method() === "GET" && /\/api\/procedures\/[^/]+$/u.test(new URL(request.url()).pathname),
  );
  await page.getByTestId("instruction-done").click();
  await expect(page.getByRole("alert").filter({ hasText: m.errors.procedure_not_waiting })).toBeVisible();
  await readAgain;
  await page.unroute("**/api/procedures/*/answers");
  await applyEveryStep([]);
});

test("protects the database by hand, its main password typed once", async () => {
  test.setTimeout(90_000);
  await page.getByRole("link", { name: m.procedure.next }).click();
  await expect(page.getByText(m.protect.agentReady)).toBeVisible();
  await page.getByLabel(m.manual.mainPassword).fill(MAIN_PASSWORD);
  await page.getByRole("button", { name: m.protect.submit }).click();
  await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  // The first check finds the settings not in effect, the second after the restart finds them.
  await applyEveryStep([false, true], "note-command-2");
  await expect(page.getByTestId("procedure-note")).toHaveText(
    format(m.procedure.noteSecretCommandInFile, { setting: "on-restore" }),
  );

  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await expect(page.getByTestId("databases").getByText(m.databases.stateProtected, { exact: true })).toBeVisible();
  // The main password went once, to plan the protection.
  expect(sent.filter((request) => request.body.includes(MAIN_PASSWORD)).map((request) => request.path)).toEqual([
    "POST /api/protections",
  ]);
});

/**
 * Stands for the person through a restore or a discard by hand: enters what the platform gives the database it
 * creates, pastes the logs of the summary task, and reports each step, until the procedure is finished.
 */
async function applyRestoreSteps(): Promise<void> {
  const state = page.getByTestId("procedure-state");
  const given: Record<string, string> = {
    database: "database-restored",
    dataVolumes: "restored-data",
    host: "restored-host",
    image: "fake-database:1",
    ref: "database-restored",
  };
  await expect(async () => {
    if (await page.getByTestId("instruction").isVisible()) {
      for (const [name, value] of Object.entries(given)) {
        const field = page.getByTestId(`ask-${name}`);
        if (await field.isVisible()) await field.fill(value, { timeout: 2000 });
      }
      const logs = page.getByTestId("summary-logs");
      if (await logs.isVisible()) {
        // As the official image prints it: no library loaded at start-up, an empty value. The person copied the end of
        // the logs only, the warnings the task prints last, without its first line nor any table.
        await logs.fill(
          "pitrus-kept-off\tarchive_mode\toff\tno archiving\n" +
            "pitrus-kept-off\tshared_preload_libraries\t\tno library that starts jobs\n" +
            "pitrus-summary-end\t1\n",
          { timeout: 2000 },
        );
      }
      await page.getByTestId("instruction-done").click({ timeout: 2000 });
      await expect(page.getByTestId("instruction-done")).toBeHidden({ timeout: 5000 });
    } else if (await page.getByTestId("tell").isVisible()) {
      for (const [name, value] of Object.entries(given)) {
        const field = page.getByTestId(`tell-${name}`);
        if (await field.isVisible()) await field.fill(value, { timeout: 2000 });
      }
      await page.getByTestId("tell").getByRole("button", { name: m.instruction.tellDone }).click({ timeout: 2000 });
    } else if (await page.getByTestId("procedure-run").isVisible()) {
      await page.getByTestId("procedure-run").click({ timeout: 2000 });
    }
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(state).toHaveText(m.procedure.stateFinished, { timeout: 1000 });
  }).toPass({ timeout: 60_000 });
}

test("restores the database by hand to the latest minute, then discards the restored database", async () => {
  test.setTimeout(120_000);
  await page.getByTestId("databases").getByRole("link", { name: m.databases.restore }).click();
  await expect(page.getByRole("heading", { name: format(m.restoreDatabase.title, { name: "orders" }) })).toBeVisible();
  await expect(page.getByTestId("restore-window").getByText(m.restoreDatabase.gapNote)).toHaveCount(1);
  // The restored database gets the original's main password, which Pitrus does not keep in manual mode.
  await page.getByLabel(m.manual.mainPassword).fill(MAIN_PASSWORD);
  await expectAccessible(page);
  await page.getByTestId("restore-submit").click();
  await page.getByRole("dialog").getByTestId("restore-confirm").click();

  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await applyRestoreSteps();
  // The start of the summary is missing: the summary is said to be incomplete, the tables never said to be none.
  await expect(page.getByTestId("summary-partial")).toHaveText(
    format(m.procedure.summaryPartial, { platform: "Dokploy" }),
  );
  await expect(page.getByText(m.procedure.summaryEmpty)).toHaveCount(0);
  await expect(page.getByTestId("restore-summary")).toHaveCount(0);
  // A restored database that loads no library: the settings of every copy are said, and nothing of libraries, which
  // would suggest the restore took some away.
  await expect(page.locator('[data-bullet="kept-off"]')).toContainText("archive_mode = off");
  await expect(page.locator('[data-bullet="kept-off"]')).not.toContainText("shared_preload_libraries");
  await expect(page.locator('[data-bullet="libraries"]')).toHaveCount(0);
  await expectAccessible(page);

  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  const restored = page.getByTestId("restored-databases").locator("[data-restored]");
  const name = (await restored.getAttribute("data-restored")) ?? "";
  await chooseInRowMenu(page, m, "restored-databases", name, m.databases.discard);
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: m.databases.discardConfirm }).click();
  await expect(page.getByText(m.procedure.kindDiscard, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await applyRestoreSteps();
  await expect(page.getByText(m.procedure.discardDone)).toBeVisible();

  // The main password went to protect the database, then to restore it: held for the session each time, never kept.
  expect(sent.filter((request) => request.body.includes(MAIN_PASSWORD)).map((request) => request.path)).toEqual([
    "POST /api/protections",
    expect.stringMatching(/^POST \/api\/protections\/db-[a-z0-9]+\/main-password$/u),
  ]);
  expect(problems).toEqual([]);
});

/** Enters a database by hand, on a server named as given, and checks it. */
async function enterDatabase(name: string, server: string): Promise<void> {
  // A page loaded anew: the draft of the database entered before, kept in this tab's memory, is gone.
  await page.goto("/databases");
  await page.getByRole("link", { name: m.databases.addManual }).click();
  const form = page.getByTestId("manual-details");
  await form.getByLabel(m.manual.name, { exact: true }).fill(name);
  await form.getByLabel(m.manual.ref).fill(`database-${name}`);
  await form.getByLabel(m.manual.image).fill("fake-database:1");
  await form.getByLabel(m.manual.server, { exact: true }).fill(server);
  await form.getByLabel(m.manual.host).fill(name);
  await form.getByLabel(m.manual.mainUser).fill("main");
  await form.getByLabel(m.manual.dataPath).fill("/data");
  await form.getByLabel(m.manual.dataVolume).fill(`${name}-data`);
  await form.getByRole("button", { name: m.manual.check }).click();
  await expect(page.getByRole("heading", { name: format(m.protect.title, { name }) })).toBeVisible();
}

test("asks whether a server under a new name is the server of the agent installed earlier", async () => {
  // The platform now shows the agent's server as "polar": the person says it is the server once named "north".
  await enterDatabase("billing", "polar");
  const question = page.getByRole("radiogroup", { name: m.protect.serverQuestion });
  await expect(question).toBeVisible();
  await expect(page.getByRole("button", { name: m.protect.install })).toHaveCount(0);
  await expectAccessible(page);
  await question.getByLabel(format(m.protect.serverIsAgentOf, { name: "north" })).check();
  await page.getByRole("button", { name: m.protect.serverAnswer }).click();
  await expect(page.getByText(m.protect.agentReady, { exact: true })).toBeVisible();
  await expect(question).toHaveCount(0);
  expect(sent.filter((request) => request.path.endsWith("/server")).map((request) => request.body)).toEqual([
    JSON.stringify({ server: null, serverName: "polar" }),
  ]);

  // Another server: a new agent may go on it, once the person says so.
  await enterDatabase("ledger", "south");
  await expect(question).toBeVisible();
  await expect(question.getByLabel(format(m.protect.serverIsAgentOf, { name: "polar" }))).toBeVisible();
  await question.getByLabel(m.protect.serverOther).check();
  await page.getByRole("button", { name: m.protect.serverAnswer }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByRole("button", { name: m.protect.install })).toBeVisible();
  expect(problems).toEqual([]);
});
