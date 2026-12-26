// The person at the interface of Pitrus, for the trials on the test Dokploy: the gestures of a first visit, of the
// settings, and of a procedure followed from its page until it finishes, in manual mode each step applied by hand
// (by-hand.ts); in every mode, the steps on the person's applications said done, and a switchover confirmed by the
// original's name once its warnings show. The texts are those the interface shows in English (apps/web/src/i18n/en.ts).
import { Secret } from "@pitrus/core";
import { expect as expectPage, type Page } from "@playwright/test";

import type { LiveClient, TestBucket } from "./access.js";
import { applyByHand, type ShownStep, tellByHand, type Workplace } from "./by-hand.js";
import { record, sleep, text } from "./dokploy.js";
import { ONCE_CONFIRMED, type PasswordHolder } from "./sign-in.js";

export type Mode = "sealed" | "disposable" | "manual";

/** Where an installation keeps its repository: a folder of the test bucket. */
export type StorageSettings = TestBucket & { readonly prefix: string };

/** The texts of the interface the person reads and clicks, in English (apps/web/src/i18n/en.ts). */
export const T = {
  setupToken: "Setup token",
  setupName: "Your name",
  setupStart: "Start",
  setupSubmit: "Create my passkey",
  /** The first visit, after the account (docs/adr/0057). */
  visit: {
    storage: "Where to keep your backups?",
    endpoint: "Address of the storage",
    bucket: "Name of the bucket",
    accessKeyId: "Key ID",
    secretAccessKey: "Secret key",
    advanced: "Advanced settings, optional: region, folder, old backups",
    prefix: "Folder in the bucket",
    check: "Check and continue",
    modes: { sealed: "With a key it keeps", disposable: "With a single-use key", manual: "Without a key, by hand" },
    panel: "Address of Dokploy",
    apiKey: "API key of Dokploy",
    skipAlerts: "Skip this step",
    done: "Pitrus is ready",
    totp: "Password + TOTP",
    password: "Password",
    again: "Type it again",
    setUpTotp: "Set up the TOTP",
    code: "Six-digit code",
    create: "Create my account",
  },
  /** The window that asks for the sign-in again, and the way back with the rescue file. */
  confirm: { password: "Current password", code: "TOTP code", submit: "Confirm" },
  recover: {
    lost: "I cannot sign in",
    useFile: "Use my rescue file",
    file: "Your rescue file",
    submit: "Get back in",
    way: "Choose your new sign-in",
    done: "You are back in",
    remove: "Remove",
  },
  newPlatformKey: "New API key",
  sealPlatformKey: "Seal this key",
  platformKeySealed: "A key is sealed",
  keyOpeningStrict: "At each restore and each protection",
  keyOpeningSave: "Save this choice",
  rescueDownload: "Download the rescue file",
  rescueSaved: "I have kept this file off this server",
  rescueContinue: "Continue",
  overview: "Overview",
  region: "Region",
  saved: "Saved.",
  unlockAndHandOver: "Open my keys for 15 minutes",
  disposableKey: "Disposable API key",
  handOver: "Hand over this key",
  signingKey: "Hand over the agent's key",
  notHeld: "The server keeps no key",
  platformKeyNeeded: "The platform API key is needed: hand it over in the platform access settings.",
  mainMenu: "Main menu",
  databases: "Databases",
  protect: "Protect",
  addManual: "Protect a database by hand",
  deactivate: "Deactivate",
  deactivateConfirm: "Deactivate the database",
  /** The menu of a database's row, named after the database: deactivate, keep longer, discard. */
  more: "More actions for {name}",
  removeSettings: "Also remove the start-up settings Pitrus added",
  stateProtected: "Protected",
  stateAbandoned: "Abandoned",
  install: "Install the agent",
  agentReady: "Installed",
  protectSubmit: "Protect the database",
  restoreRisk: "I understand that a restore is not possible as things stand",
  agree: "I agree",
  next: "Protect the database",
  toDatabases: "Back to the databases",
  finished: "Finished",
  unconfirmed: "Waiting for your agreement",
  blocked: "Blocked",
  manual: {
    name: "Name",
    ref: "Reference on the platform",
    image: "Image, with its tag",
    server: "Server",
    placeRef: "Place",
    host: "Host name on the platform's network",
    port: "Port",
    mainUser: "Main user",
    dataPath: "Where its container mounts its data",
    dataVolume: "Data volume",
    command: "Its own start-up command, one item per line",
    arguments: "Its start-up arguments, one per line",
    onNetwork: "It joins the platform's network",
    check: "Check the database",
    mainPassword: "Main password",
  },
  show: "Show",
  checkQuestion: "What did the check task of the job give?",
  checkYes: "It exited with 0",
  checkNo: "It exited with another code",
  checkFailed: "A task of the job failed",
  noteRaised: "The task {task} exited with 1: it notes something of the database, which stops nothing",
  tellDone: "Send",
  alertJson: "JSON",
  alertUrl: "Webhook address",
  saveAlert: "Save the alert channel",
};

/**
 * The texts a procedure's page and the hand-over of a key show, in the language of the interface: English by default,
 * French once the person picks it (the end criterion of S17 is in both).
 */
export interface ProcedureTexts {
  readonly finished: string;
  readonly blocked: string;
  readonly unconfirmed: string;
  readonly agree: string;
  readonly show: string;
  readonly checkQuestion: string;
  readonly checkYes: string;
  readonly checkNo: string;
  readonly checkFailed: string;
  readonly noteRaised: string;
  readonly tellDone: string;
  readonly disposableKey: string;
  readonly handOver: string;
  /** The button of a procedure that asks for the agent's signing key, once the one handed over has expired. */
  readonly signingKey: string;
  readonly unlockAndHandOver: string;
  readonly notHeld: string;
  /** What a procedure says when the key it needs is no longer held, its quarter of an hour over. */
  readonly platformKeyNeeded: string;
}

/** The texts of apps/web/src/i18n/fr.ts the trials read in French. */
export const FR: ProcedureTexts = {
  finished: "Terminé",
  blocked: "Bloqué",
  unconfirmed: "En attente de votre accord",
  agree: "J'accepte",
  show: "Montrer",
  checkQuestion: "Qu'a donné la tâche de vérification du travail ?",
  checkYes: "Elle s'est terminée avec 0",
  checkNo: "Elle s'est terminée avec un autre code",
  checkFailed: "Une tâche du travail a échoué",
  noteRaised: "La tâche {task} est sortie avec 1 : elle note quelque chose de la base, qui n'arrête rien",
  tellDone: "Envoyer",
  disposableKey: "Clé d'API jetable",
  handOver: "Remettre cette clé",
  signingKey: "Transmettre la clé de l'agent",
  unlockAndHandOver: "Ouvrir mes clés pour 15 minutes",
  notHeld: "Le serveur ne garde aucune clé",
  platformKeyNeeded:
    "La clé d'API de la plateforme est nécessaire : transmettez-la dans les réglages de l'accès à la plateforme.",
};

/**
 * The first step of the first visit (docs/adr/0057): the account, its keys protected by its passkey, or by a password
 * with its TOTP, which then answers each confirmation the page asks for.
 */
export async function firstVisit(page: Page, setupToken: string, holder?: PasswordHolder): Promise<void> {
  await page.goto("/setup");
  await page.getByRole("link", { name: T.setupStart, exact: true }).click();
  await page.getByLabel(T.setupToken, { exact: true }).fill(setupToken);
  await page.getByLabel(T.setupName).fill("Trial person");
  if (holder === undefined) {
    await page.getByRole("button", { name: T.setupSubmit }).click();
  } else {
    await page.getByRole("radio", { name: T.visit.totp }).check();
    await page.getByLabel(T.visit.password, { exact: true }).fill(holder.password.reveal());
    await page.getByLabel(T.visit.again, { exact: true }).fill(holder.password.reveal());
    await page.getByRole("button", { name: T.visit.setUpTotp }).click();
    holder.takeKey((await page.getByTestId("totp-secret").textContent()) ?? "");
    await page.getByLabel(T.visit.code).fill(await holder.code());
    await page.getByRole("button", { name: T.visit.create, exact: true }).click();
    holder.answerOn(page, T.confirm);
  }
  await expectPage(page.getByRole("heading", { name: T.visit.storage })).toBeVisible({ timeout: 30_000 });
}

/**
 * The steps that follow: the storage, in the step's folder of the test bucket, which Pitrus tries before it saves it;
 * the access to Dokploy, its key tried too; the rescue file; the alerts, left for later. Then the strict level
 * (docs/adr/0054), where a procedure goes on to the next one only when the person asks for it. Gives the text of the
 * rescue file, which opens everything: never to be logged.
 */
export async function settle(
  page: Page,
  mode: Mode,
  storage: StorageSettings,
  panel: string,
  memberKey: Secret,
): Promise<Secret> {
  const patient = { timeout: 30_000 };
  await page.goto("/visit/storage");
  await page.getByLabel(T.visit.endpoint).fill(storage.endpoint);
  await page.getByLabel(T.visit.bucket).fill(storage.bucket);
  await page.getByLabel(T.visit.accessKeyId).fill(storage.accessKey.reveal());
  await page.getByLabel(T.visit.secretAccessKey, { exact: true }).fill(storage.secretKey.reveal());
  await page.getByRole("button", { name: T.visit.advanced }).click();
  await page.getByLabel(T.region, { exact: true }).fill(storage.region);
  await page.getByLabel(T.visit.prefix).fill(storage.prefix);
  await page.getByRole("button", { name: T.visit.check }).click();

  await page.getByRole("radio", { name: T.visit.modes[mode] }).check(patient);
  if (mode !== "manual") await page.getByLabel(T.visit.panel, { exact: true }).fill(panel);
  if (mode === "sealed") await page.getByLabel(T.visit.apiKey, { exact: true }).fill(memberKey.reveal());
  await page.getByRole("button", { name: mode === "sealed" ? T.visit.check : T.rescueContinue }).click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: T.rescueDownload }).click(),
  ]);
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  await page.getByLabel(T.rescueSaved).check();
  await page.getByRole("button", { name: T.rescueContinue }).click();
  await page.getByRole("link", { name: T.visit.skipAlerts }).click(patient);
  await expectPage(page.getByRole("heading", { name: T.visit.done })).toBeVisible(patient);

  await page.goto("/settings/security");
  const opening = page.locator("#key-opening");
  await opening.getByLabel(T.keyOpeningStrict, { exact: true }).check();
  await opening.getByRole("button", { name: T.keyOpeningSave, exact: true }).click();
  await expectPage(opening.getByRole("status")).toHaveText(T.saved, ONCE_CONFIRMED);
  return Secret.of(Buffer.concat(chunks).toString("utf8"));
}

/**
 * The way back of a person who lost everything but the rescue file (docs/adr/0057): signed out, no way in left, the
 * file signs them in, a new passkey is made, and the former one, if any, is removed. The key of Dokploy is not in the
 * file: it is given again, in the mode that keeps one.
 */
export async function comeBack(page: Page, mode: Mode, file: Secret, memberKey: Secret): Promise<void> {
  const patient = { timeout: 30_000 };
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await page.getByRole("link", { name: T.recover.lost }).click();
  await page.getByRole("link", { name: T.recover.useFile }).click();
  await page.getByLabel(T.recover.file, { exact: true }).setInputFiles({
    name: "pitrus-rescue.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(file.reveal()),
  });
  await page.getByRole("button", { name: T.recover.submit }).click();
  await expectPage(page.getByRole("heading", { name: T.recover.way })).toBeVisible(patient);
  await page.getByRole("button", { name: T.setupSubmit }).click();
  await expectPage(page.getByRole("heading", { name: T.recover.done })).toBeVisible(patient);
  const former = page.getByTestId("former-way");
  if ((await former.count()) > 0) {
    await former.getByRole("button", { name: T.recover.remove }).click();
    await expectPage(former).toHaveCount(0, patient);
  }
  if (mode !== "sealed") return;
  await expectPage(page.getByTestId("platform-key-left")).toBeVisible(patient);
  await page.goto("/settings");
  const access = page.locator("#access");
  await access.getByLabel(T.newPlatformKey, { exact: true }).fill(memberKey.reveal());
  await access.getByRole("button", { name: T.sealPlatformKey }).click();
  await expectPage(page.getByTestId("platform-key-state")).toHaveText(T.platformKeySealed, patient);
}

/**
 * The alert channel, in JSON, at an address of the trial's receiver (src/receiver.ts): the failures the interface and
 * the agents find are posted there. Saving it asks for the passkey, which the virtual authenticator gives.
 */
export async function setAlertChannel(page: Page, url: string): Promise<void> {
  await page.goto("/settings");
  const section = page.locator("#alerts");
  await section.getByLabel(T.alertJson, { exact: true }).check();
  await section.getByLabel(T.alertUrl, { exact: true }).fill(url);
  await section.getByRole("button", { name: T.saveAlert }).click();
  await expectPage(section.getByText(T.saved)).toBeVisible(ONCE_CONFIRMED);
}

/** Hands the platform key over to the server for the next procedure, in the modes with a key. */
export async function handOverKey(
  page: Page,
  mode: Mode,
  disposable: Secret | undefined,
  texts: ProcedureTexts = T,
): Promise<void> {
  if (mode === "manual") return;
  await page.goto("/settings");
  const accessSection = page.locator("#access");
  // The server's answer, waited for: a key still held from before shows at once, while the new handover may not have
  // reached the server yet, and a page that moves on would cut it off.
  const handedOver = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/platform-key/handover" && response.request().method() === "POST",
    ONCE_CONFIRMED,
  );
  if (mode === "disposable") {
    if (disposable === undefined) throw new Error("No disposable key was created.");
    await accessSection.getByLabel(texts.disposableKey).fill(disposable.reveal());
    await accessSection.getByRole("button", { name: texts.handOver }).click();
  } else {
    await accessSection.getByRole("button", { name: texts.unlockAndHandOver }).click();
  }
  const answer = await handedOver;
  if (!answer.ok()) throw new Error(`The server refused the platform key (${String(answer.status())}).`);
  await expectPage(page.getByTestId("platform-key-held")).not.toHaveText(texts.notHeld, { timeout: 30_000 });
}

/** Asks for the protection of the database shown, and confirms what it does to it, its restart included. */
export async function askProtection(page: Page): Promise<void> {
  await page.getByRole("button", { name: T.protectSubmit }).click();
  await page.getByRole("dialog").getByTestId("protect-confirm").click();
}

/**
 * Asks for the agent of the server of the database shown: by hand, on its own; with a key, by asking for the
 * protection, which installs the agent first. Leaving the page once the agent is there leaves the protection unasked.
 */
export async function askAgent(page: Page, mode: Mode): Promise<void> {
  if (mode === "manual") await page.getByRole("button", { name: T.install }).click();
  else await askProtection(page);
}

/** A procedure's state, as the API gives it to the page's session. */
export async function procedureState(page: Page, procedure: string): Promise<string | undefined> {
  const response = await page.request.get(`/api/procedures/${procedure}`);
  if (!response.ok()) throw new Error(`The API answers ${String(response.status())} for the procedure.`);
  return ((await response.json()) as { state?: string }).state;
}

/**
 * What the API says of a procedure that does not finish: its state, the step it waits on and what its last run came
 * to (no secret: the API gives none), and what its page shows.
 */
export async function procedureSummary(page: Page, procedure: string): Promise<string> {
  const response = await page.request.get(`/api/procedures/${procedure}`);
  const view = response.ok() ? ((await response.json()) as Record<string, unknown>) : {};
  const said = JSON.stringify({ state: view.state, pending: view.pending, detail: view.detail });
  const shown = await page
    .locator("main")
    .innerText()
    .catch(() => "");
  return `${said.slice(0, 2000)}\n${shown.slice(0, 2000)}`;
}

/** Whether a procedure in a state runs by itself, without the person. */
export function isRunning(state: string | undefined): boolean {
  return state === "running" || state === "cleaning-up";
}

/** The steps a procedure shows, applied by hand: its pending step as the API gives it, its secrets revealed. */
async function shownStep(
  page: Page,
  procedure: string,
  texts: ProcedureTexts,
): Promise<{ step: string; shown: ShownStep } | undefined> {
  // From the page, not from Node: the browser alone may reach the host where the trial maps it (src/browser.ts).
  const answer = await page.evaluate(async (path) => {
    const response = await fetch(path, { headers: { accept: "application/json" } });
    return { ok: response.ok, status: response.status, body: response.ok ? await response.json() : null };
  }, `/api/procedures/${procedure}`);
  if (!answer.ok) throw new Error(`The API answers ${String(answer.status)} for the procedure.`);
  const view = answer.body as {
    pending: {
      kind: string;
      step: string;
      message: string;
      values: { name: string; value?: string; secret?: true }[];
      files: { index: number; name: string; content?: string; secret?: true }[];
      asks?: string[];
      check?: { task: string; notes: unknown[] };
    } | null;
  };
  const pending = view.pending;
  if (pending?.kind !== "apply") return undefined;
  // The secrets, shown on request in the interface, each after a confirmation by the passkey: on the instruction of
  // this step, once the screen shows it, never on the one of the step before.
  const revealed = new Map<string, string>();
  const instruction = page.locator(`[data-testid="instruction"][data-step="${pending.step}"]`);
  await expectPage(instruction).toBeVisible({ timeout: 60_000 });
  const buttons = page
    .locator(`[data-testid="instruction-values"][data-step="${pending.step}"]`)
    .getByRole("button", { name: texts.show });
  const count = await buttons.count();
  for (let index = 0; index < count; index += 1) {
    const [answer] = await Promise.all([
      page.waitForResponse((item) => item.url().endsWith(`/api/procedures/${procedure}/secret`)),
      buttons.nth(0).click(),
    ]);
    const path = answer.request().postDataJSON() as { value?: string; file?: number };
    const { value } = (await answer.json()) as { value: string };
    revealed.set(path.value === undefined ? `file:${String(path.file)}` : `value:${path.value}`, value);
  }
  const values: Record<string, string> = {};
  for (const item of pending.values) {
    const found = item.secret === true ? revealed.get(`value:${item.name}`) : item.value;
    if (found === undefined) throw new Error(`The value ${item.name} of the step was not revealed.`);
    values[item.name] = found;
  }
  const files = pending.files.map((item) => {
    const content = item.secret === true ? revealed.get(`file:${String(item.index)}`) : item.content;
    if (content === undefined) throw new Error(`The file ${item.name} of the step was not revealed.`);
    return { name: item.name, content };
  });
  return {
    step: pending.step,
    shown: {
      message: pending.message,
      values,
      files,
      ...(pending.asks === undefined ? {} : { asks: pending.asks }),
      ...(pending.check === undefined ? {} : { check: pending.check }),
    },
  };
}

/** The facts a pending step asks of a database, and the restored database the procedure is about, if any. */
async function shownFacts(page: Page, procedure: string): Promise<{ facts: string[]; restored?: string } | undefined> {
  const response = await page.request.get(`/api/procedures/${procedure}`);
  const view = (await response.json()) as {
    pending: { kind: string; facts?: string[] } | null;
    restored: { name: string } | null;
  };
  if (view.pending?.kind !== "tell") return undefined;
  return { facts: view.pending.facts ?? [], ...(view.restored === null ? {} : { restored: view.restored.name }) };
}

/**
 * Drives a procedure from its page until it is finished: runs it, agrees to its notices, applies its steps by hand in
 * manual mode, and looks again while it waits for the agent. Fails as soon as it is blocked.
 */
export async function finishProcedure(
  page: Page,
  place: Workplace,
  what: string,
  texts: ProcedureTexts = T,
  /** For a switchover: the original's name, which the person types once the warnings show. */
  typedName?: string,
  /**
   * Returns as soon as the procedure runs by itself, the person's part done for now, rather than when it finishes:
   * for a trial that follows it from another page and keeps this one for the gestures that unlock the keys.
   */
  options: {
    readonly untilRunning?: boolean;
    /** Hands the platform key over again, when the procedure says it is no longer held. */
    readonly handOver?: () => Promise<void>;
  } = {},
): Promise<void> {
  await expectPage(page).toHaveURL(/\/procedures\/[^/]+$/u, ONCE_CONFIRMED);
  const procedure = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  const state = page.getByTestId("procedure-state");
  const deadline = Date.now() + 1_800_000;
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`${what} did not finish within 30 minutes: ${await procedureSummary(page, procedure)}`);
    }
    if (options.untilRunning === true && isRunning(await procedureState(page, procedure))) return;
    const shown = (await state.textContent())?.trim() ?? "";
    if (shown === texts.finished) return;
    if (options.handOver !== undefined && (await page.getByText(texts.platformKeyNeeded).isVisible())) {
      // The key's quarter of an hour ended during the procedure: the person hands it over again, then comes back.
      console.log(`${what}: the platform key handed over again`);
      const back = page.url();
      await options.handOver();
      await page.goto(back);
      continue;
    }
    if (shown === texts.blocked) {
      const detail = await page.locator("main").innerText();
      throw new Error(`${what} is blocked:\n${detail.slice(0, 2000)}`);
    }
    if (await page.getByTestId("instruction").isVisible()) {
      const pending = await shownStep(page, procedure, texts);
      if (pending !== undefined) {
        console.log(`${what}: ${pending.step}, applied by hand (${pending.shown.message})`);
        const report = await applyByHand(place, pending.shown);
        // What the step's tasks gave, without a value: whether one failed, the check's answer, the notes raised.
        const gave = [
          ...(report.failed === true ? ["a task failed"] : []),
          ...(report.answer === undefined ? [] : [`answer ${String(report.answer)}`]),
          ...(report.notes ?? []).map((task) => `note of ${task}`),
        ];
        if (gave.length > 0) console.log(`${what}: ${pending.step} gave ${gave.join(", ")}`);
        // What the platform gave the database the step created, and the logs of a summary task, as the person enters them.
        for (const [name, given] of Object.entries(report.outcome ?? {})) {
          await page.getByTestId(`ask-${name}`).fill(given);
        }
        for (const field of ["summary-logs", "check-logs"]) {
          const logs = page.getByTestId(field);
          if (report.summary !== undefined && (await logs.isVisible())) await logs.fill(report.summary);
        }
        const question = page.getByRole("radiogroup", { name: texts.checkQuestion });
        if (await question.isVisible()) {
          const label =
            report.failed === true ? texts.checkFailed : report.answer === true ? texts.checkYes : texts.checkNo;
          await question.getByRole("radio", { name: label }).check();
          for (const task of report.notes ?? []) {
            await page.getByLabel(texts.noteRaised.replace("{task}", task)).check();
          }
        }
        await page.getByTestId("instruction-done").click();
        // The report taken, the procedure goes on, and the next step to apply by hand may show at once in the same
        // place, with the same button: the API says when the step reported is no longer the one awaited.
        const reported = pending.step;
        // Five minutes: a run between two steps by hand may read the bucket, or wait on the platform.
        const deadline = Date.now() + 300_000;
        for (;;) {
          // An answer of the API that is not one stops the trial: read as a procedure gone on, it would apply the
          // same step a second time.
          const response = await page.request.get(`/api/procedures/${procedure}`);
          if (!response.ok())
            throw new Error(`${what}: the API answers ${String(response.status())} for the procedure.`);
          const view = (await response.json()) as {
            state?: string;
            pending?: { kind?: string; step?: string } | null;
          };
          // Running again after the report, the procedure has not yet come to its next stop: the screen may still show
          // the step reported. Once it stops elsewhere, the next step is read from the API, and from its own
          // instruction on the screen; a request of another kind, such as facts to tell, is the next step too.
          const moving = view.state === "running" || view.state === "cleaning-up";
          const same =
            view.state === "awaiting-person" && view.pending?.kind === "apply" && view.pending.step === reported;
          if (!moving && !same) break;
          if (Date.now() > deadline) {
            // What the screen and the API say then, never the step's values: the alerts, the state, the step pending.
            const alerts = await page.getByRole("alert").allInnerTexts();
            throw new Error(
              `${what}: the procedure has not moved on five minutes after the report of ${reported}; it is ` +
                `${view.state ?? "?"}; alerts: ${JSON.stringify(alerts)}`,
            );
          }
          await page.waitForTimeout(1000);
        }
        continue;
      }
    }
    if (await page.getByTestId("tell").isVisible()) {
      // Facts of the restored database no step gave: the person reads them on the platform.
      const asked = await shownFacts(page, procedure);
      if (asked !== undefined) {
        if (asked.restored === undefined) throw new Error(`${what} asks facts of a database the trial does not know.`);
        console.log(`${what}: tells ${asked.facts.join(", ")} of ${asked.restored}`);
        const told = await tellByHand(place, asked.restored, asked.facts);
        for (const [name, given] of Object.entries(told)) await page.getByTestId(`tell-${name}`).fill(given);
        await page.getByTestId("tell").getByRole("button", { name: texts.tellDone }).click();
        await expectPage(page.getByTestId("tell")).toBeHidden({ timeout: 60_000 });
        continue;
      }
    }
    const act = page.getByTestId("act");
    if (await act.isVisible()) {
      // A step on the person's applications, asked in every mode: the trial has none, so it is done at once.
      const step = (await act.getAttribute("data-step")) ?? "";
      console.log(`${what}: ${step}, done by the person`);
      await page.getByTestId("act-done").click();
      await expectPage(page.locator(`[data-testid="act"][data-step="${step}"]`)).toBeHidden({ timeout: 300_000 });
      continue;
    }
    // The agent's key, handed over for a quarter of an hour, expired during a long procedure: the person hands it over
    // again, through their passkey, and the procedure goes on.
    const signingKey = page.getByRole("button", { name: texts.signingKey });
    if (await signingKey.isVisible()) {
      console.log(`${what}: the agent's key handed over again`);
      await signingKey.click();
      await expectPage(signingKey).toBeHidden(ONCE_CONFIRMED);
      continue;
    }
    const confirmSwitchover = page.getByTestId("switchover-confirm");
    if (await confirmSwitchover.isVisible()) {
      if (typedName === undefined) throw new Error(`${what} asks for a name the trial was not given.`);
      console.log(`${what}: the warnings read, the name typed`);
      await confirmSwitchover.click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("textbox").fill(typedName);
      await dialog.getByRole("textbox").press("Enter");
      await expectPage(dialog).toBeHidden({ timeout: 120_000 });
      // The dialog closes as the confirmation leaves: the procedure moves on once the server answers, slower while other
      // procedures run. Until then the button stays, busy, and a second click would confirm twice.
      await expectPage(confirmSwitchover)
        .toBeHidden({ timeout: 300_000 })
        .catch(() => undefined);
      continue;
    }
    if (shown === texts.unconfirmed) {
      await page.getByLabel(texts.agree).check();
    }
    const runButton = page.getByTestId("procedure-run");
    if ((await runButton.isVisible()) && (await runButton.isEnabled())) {
      await runButton.click();
      await page.waitForLoadState("networkidle").catch(() => undefined);
    }
    await sleep(5000);
  }
}

/**
 * Opens the list of the databases from the main menu, by its exact name: the screen of a finished procedure links back
 * to the databases too, and the trail at the top of a page below them.
 */
export async function openDatabases(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: T.mainMenu })
    .getByRole("link", { name: T.databases, exact: true })
    .click();
}

/** How long a disposable key lives: Dokploy refuses less than a day. The trials delete it at their end all the same. */
const DISPOSABLE_KEY_SECONDS = 86_400;

/**
 * A key of the dedicated member's with an expiry, as the person creates on that account for the procedures, without
 * a limit of requests: a key of Dokploy is limited to a few requests unless told otherwise, and a procedure makes
 * many (`429 Rate limit exceeded` at the first list of the databases).
 */
export async function createDisposableKey(
  member: LiveClient,
  name: string,
): Promise<{ readonly id: string; readonly key: Secret }> {
  const organizationId = text(record(await member.get("user.get", {}), "member"), "organizationId");
  const created = record(
    await member
      .post("user.createApiKey", {
        name,
        expiresIn: DISPOSABLE_KEY_SECONDS,
        metadata: { organizationId },
        rateLimitEnabled: false,
      })
      .catch((error: unknown) => {
        throw new Error(
          `Dokploy refused the member a key of its own (${(error as Error).message}): the disposable mode ` +
            "cannot run on the member's rights.",
        );
      }),
    "API key",
  );
  return { id: text(created, "id"), key: Secret.of(text(created, "key")) };
}
