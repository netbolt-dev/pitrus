// `pnpm --filter @pitrus/live s16`: the end criterion of S16 on the test Dokploy. Pitrus, built from
// the workspace, runs on localhost, a fresh installation for each access mode; a person at its interface (Chromium,
// with a passkey) sets it up, then installs the agent of a database's server, protects the database and deactivates
// it, with the agent's image built from the commit:
// - with a sealed key, the member's, sealed in the browser and handed over before each procedure;
// - with a disposable key, one the dedicated member creates on its own account with an expiry, with its key, and
//   deletes after: the member's rights, not the owner's, carry the procedures, as in the sealed mode (architecture,
//   section 3.1). A Dokploy that refuses the member its own key fails the trial, and says so;
// - by hand: the person enters what the platform shows of the database, then applies each step shown through Dokploy's
//   API with the owner's key (src/by-hand.ts), the secrets of a step revealed by the interface, and reports it.
// After each procedure, the trial looks on Dokploy: the agent's service runs, the database runs with its start-up
// settings (and without them once removed), the agent's state is in the bucket. No secret the trial knows shows in the
// server's output, and the page logs no error. Each mode puts away the services it created (the agent and any job);
// the global setup deletes what is left, empties the step's folder of the bucket, and compares the inventories.
// Pitrus names the agents and jobs after identifiers of its own, without the step's prefix: the trial writes each down
// before the request that may create a service under it, in a file of the git folder (src/owners.ts), so that
// `PITRUS_LIVE_PREFIX=s16- pnpm --filter @pitrus/live clean` finds them even after a trial that died.
// It runs beside the trials of other runs: its server creates one service at a time with them (the lock of the
// creations, `PITRUS_DOKPLOY_CREATION_LOCK`), and the services it counts and puts away are only those it created: new
// since the mode started, and named for the step or for an owner it wrote down (`createdByTheTrial`). A service of
// another run, or of a tool started by hand, is never one of them. Two runs of this trial never go at once: their
// agents' names cannot be told apart.
// PITRUS_LIVE_MODES runs some of the modes only, such as `manual` or `sealed,disposable`. PITRUS_LIVE_SERVER puts the
// databases, and so the agent and the jobs, on a remote server of the test Dokploy, which the person names by hand as
// Dokploy shows it (src/server.ts); without it, on the panel's own server.
import { randomBytes } from "node:crypto";

import type { Secret } from "@pitrus/core";
import { expect as expectPage, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess, type TestAccess } from "../src/access.js";
import { bucketStorage, stepBucketPrefix, testBucket } from "../src/bucket.js";
import { openPerson, type Person } from "../src/browser.js";
import { deleteCompose } from "../src/compose.js";
import { createDatabase } from "../src/databases.js";
import { type Json, record, servicesOf, testEnvironment, text, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, onRemoteServer } from "../src/image.js";
import {
  createDisposableKey,
  finishProcedure,
  firstVisit,
  handOverKey,
  type Mode,
  openDatabases,
  settle,
  T,
} from "../src/interface.js";
import { enterByHand as enterDetailsByHand } from "../src/protection-gestures.js";
import { createdByTheTrial, ownersFile, ownersInPath, readOwners, writeOwners } from "../src/owners.js";
import { PitrusServer } from "../src/pitrus.js";
import { holdInterfaceTrial } from "../src/run-lock.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { liveServer } from "../src/server.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";

/** Each mode on a database of its own, of a version of its own; two remove the start-up settings as they deactivate. */
const MODES: readonly { readonly mode: Mode; readonly version: number; readonly removeSettings: boolean }[] = [
  { mode: "sealed", version: 17, removeSettings: false },
  { mode: "disposable", version: 15, removeSettings: true },
  { mode: "manual", version: 19, removeSettings: true },
];

/** The modes this run tries. */
function chosenModes(): typeof MODES {
  const asked = process.env.PITRUS_LIVE_MODES?.split(",").map((item) => item.trim());
  if (asked === undefined) return MODES;
  const unknown = asked.filter((item) => !MODES.some((entry) => entry.mode === item));
  if (unknown.length > 0) throw new Error(`PITRUS_LIVE_MODES names modes that do not exist: ${unknown.join(", ")}.`);
  return MODES.filter((entry) => asked.includes(entry.mode));
}

const prefix = stepPrefix();
const run = randomBytes(3).toString("hex");
let access: TestAccess;
let owner: LiveClient;
let member: LiveClient;
let environmentId: string;
let image: string;
/** The databases of the trial, by mode: their `postgresId`. The global setup deletes them, their volumes emptied. */
const databases = new Map<Mode, string>();

let releaseTrial: (() => void) | undefined;

beforeAll(async () => {
  // One trial of the interface at a time on the machine, s16 or s17, whatever its prefix (one word for both).
  releaseTrial = holdInterfaceTrial();
  access = readTestAccess();
  owner = ownerClient(access);
  member = memberClient(access);
  environmentId = await testEnvironment(member);
  const serverId = await liveServer(owner, member);
  // An image lives in the Docker that built it: on a remote server, the agent's is built there.
  const recipe = serverId === undefined ? AGENT_IMAGE : onRemoteServer(AGENT_IMAGE, serverId);
  const built = await buildImage(access, member, environmentId, recipe, process.env.PITRUS_COMMIT);
  image = built.image;
  console.log(
    `Image ${image}, commit ${built.revision}${built.uncommittedChanges ? " (uncommitted changes left out)" : ""}`,
  );
  for (const { mode, version } of chosenModes()) {
    const name = `${prefix}${mode}-${String(version)}`;
    const postgresId = await createDatabase(owner, member, {
      environmentId,
      name,
      version,
      ...(serverId === undefined ? {} : { serverId }),
    });
    await waitFor(
      `${name} to run`,
      async () =>
        record(await member.get("postgres.one", { postgresId }), "database").applicationStatus === "done"
          ? true
          : undefined,
      { timeoutMs: 600_000 },
    );
    databases.set(mode, postgresId);
  }
});

afterAll(() => {
  releaseTrial?.();
});

/** Whether the mode created a service: new since it started, named for the step or for an owner it wrote down. */
function createdHere(name: string, before: { has(name: string): boolean }): boolean {
  return createdByTheTrial(name, before, prefix, readOwners(ownersFile(stepWord(prefix))));
}

/** A database as the owner reads it on Dokploy. */
async function dokployDatabase(postgresId: string): Promise<Json> {
  return record(await owner.get("postgres.one", { postgresId }), "database");
}

/** The start-up arguments of a database on Dokploy. */
async function argumentsOf(postgresId: string): Promise<string[]> {
  const database = await dokployDatabase(postgresId);
  return Array.isArray(database.args) ? database.args.map(String) : [];
}

/** The names of the compose services of the test environment. */
async function composeNames(): Promise<Map<string, string>> {
  const services = await servicesOf(owner, environmentId, "compose");
  return new Map(services.map((service) => [text(service, "name"), text(service, "composeId")] as const));
}

/** The manual details of a database, as the person reads them on the platform (src/protection-gestures.ts). */
async function enterByHand(page: Page, postgresId: string): Promise<void> {
  await enterDetailsByHand(page, access, postgresId);
}

/** Deletes the compose services a mode created (its agent, a job left), even after a failure, and only those. */
async function putAway(before: ReadonlyMap<string, string>): Promise<void> {
  for (const [name, composeId] of await composeNames()) {
    if (!createdHere(name, before)) continue;
    console.log(`Deleting ${name}`);
    // Each service is tried, even after another could not be deleted.
    try {
      const appName = text(record(await owner.get("compose.one", { composeId }), "compose service"), "appName");
      await deleteCompose(owner, { composeId, appName });
    } catch (error) {
      console.log(`${name} could not be deleted: ${(error as Error).message}`);
    }
  }
}

describe.each(chosenModes())("in $mode mode", ({ mode, version, removeSettings }) => {
  it(`installs an agent, protects PostgreSQL ${String(version)} and deactivates it`, async () => {
    const postgresId = databases.get(mode);
    if (postgresId === undefined) throw new Error("The database was not created.");
    const name = `${prefix}${mode}-${String(version)}`;
    const storagePrefix = `${stepBucketPrefix(stepWord(prefix))}${mode}-${run}`;
    // What the mode finds, read in the try: put away whatever it creates even if a first read fails. Without the
    // services it found, nothing is put away: nothing was created before them.
    let before: ReadonlyMap<string, string> | undefined;
    let disposable: { readonly id: string; readonly key: Secret } | undefined;
    let server: PitrusServer | undefined;
    let person: Person | undefined;
    let succeeded = false;
    try {
      const found = await composeNames();
      before = found;
      const argumentsBefore = await argumentsOf(postgresId);
      const mainPassword = text(await dokployDatabase(postgresId), "databasePassword");
      if (mode === "disposable") disposable = await createDisposableKey(member, `${prefix}disposable-${run}`);
      server = await PitrusServer.start(image);
      // The owners Pitrus names its services after are written down before it creates any (src/owners.ts).
      person = await openPerson(server.origin, (path) => {
        writeOwners(ownersFile(stepWord(prefix)), ownersInPath(path));
      });
      const { page } = person;
      await firstVisit(page, server.setupToken);
      await settle(page, mode, { ...testBucket(access), prefix: storagePrefix }, access.url, access.member);

      // The agent of the database's server, installed from the protection of the database.
      await handOverKey(page, mode, disposable?.key);
      if (mode === "manual") {
        await enterByHand(page, postgresId);
      } else {
        await openDatabases(page);
        await page
          .getByTestId("platform-databases")
          .locator(`[data-platform-database="${name}"]`)
          .getByRole("link", { name: T.protect })
          .click();
      }
      await page.getByRole("button", { name: T.install }).click();
      await finishProcedure(page, { owner, environmentId }, `${mode}: the installation`);
      const agents = [...(await composeNames()).keys()].filter((item) => createdHere(item, found));
      expect(agents, "the agent's service, new on Dokploy").toHaveLength(1);
      console.log(`${mode}: the agent ${agents[0] ?? ""} runs`);

      // The database protected: its start-up settings written, the database restarted, the agent tracking it.
      await handOverKey(page, mode, disposable?.key);
      if (mode === "manual") {
        await enterByHand(page, postgresId);
      } else {
        await page.goto("/databases");
        await page
          .getByTestId("platform-databases")
          .locator(`[data-platform-database="${name}"]`)
          .getByRole("link", { name: T.protect })
          .click();
      }
      await expectPage(page.getByText(T.agentReady)).toBeVisible({ timeout: 30_000 });
      if (mode === "manual") await page.getByLabel(T.manual.mainPassword).fill(mainPassword);
      const risk = page.getByLabel(T.restoreRisk);
      if (await risk.isVisible()) throw new Error("The protection warns that a restore would not be possible.");
      await page.getByRole("button", { name: T.protectSubmit }).click();
      await finishProcedure(page, { owner, environmentId }, `${mode}: the protection`);
      const argumentsProtected = await argumentsOf(postgresId);
      expect(argumentsProtected.length, "the start-up arguments the protection added").toBeGreaterThan(
        argumentsBefore.length,
      );
      expect((await dokployDatabase(postgresId)).applicationStatus, "the database after its restart").toBe("done");
      const objects: string[] = [];
      for await (const key of bucketStorage(testBucket(access), `${storagePrefix}/`).list("")) objects.push(key);
      expect(objects.length, "the objects the agent wrote in the bucket").toBeGreaterThan(0);
      await page.goto("/databases");
      await expectPage(page.getByTestId("databases").getByText(T.stateProtected, { exact: true })).toBeVisible({
        timeout: 30_000,
      });

      // The database deactivated, its settings kept or removed.
      await handOverKey(page, mode, disposable?.key);
      await page.goto("/databases");
      await page.getByTestId("databases").getByRole("button", { name: T.deactivate }).click();
      const dialog = page.getByRole("dialog");
      if (removeSettings) await dialog.getByLabel(T.removeSettings).check();
      await dialog.getByRole("button", { name: T.deactivateConfirm }).click();
      await finishProcedure(page, { owner, environmentId }, `${mode}: the deactivation`);
      await page.goto("/databases");
      await expectPage(page.getByTestId("databases").getByText(T.stateAbandoned, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      expect(await argumentsOf(postgresId), "the start-up arguments after the deactivation").toEqual(
        removeSettings ? argumentsBefore : argumentsProtected,
      );
      expect((await dokployDatabase(postgresId)).applicationStatus, "the database after the deactivation").toBe("done");

      // No secret the trial knows in the server's output; no error in the page.
      const secrets = [access.member.reveal(), mainPassword, testBucket(access).secretKey.reveal()];
      if (disposable !== undefined) secrets.push(disposable.key.reveal());
      const leaks = server.output.filter((line) => secrets.some((secret) => line.includes(secret)));
      expect(leaks.length, "lines of the server's output that show a secret").toBe(0);
      expect(person.problems, "errors of the page").toEqual([]);
      succeeded = true;
    } finally {
      // Every step is tried, even after another failed: a browser that does not close keeps nothing on the server.
      const snapshot = before;
      const key = disposable;
      const steps: TeardownStep[] = [
        { what: "the browser", run: async () => person?.browser.close() },
        { what: "the server of Pitrus", run: async () => server?.stop() },
      ];
      if (snapshot !== undefined) steps.push({ what: "the services of the mode", run: () => putAway(snapshot) });
      if (key !== undefined) {
        const apiKeyId = key.id;
        // The member deletes its key; the owner does if the member cannot.
        steps.push({
          what: "the disposable key",
          run: async () => {
            await member
              .post("user.deleteApiKey", { apiKeyId })
              .catch(() => owner.post("user.deleteApiKey", { apiKeyId }));
          },
        });
      }
      // After a failure of the mode, its own error is the one reported; the putting away's failures are printed.
      await runEveryStep(steps).catch((error: unknown) => {
        if (succeeded) throw error;
        console.log((error as Error).message);
      });
    }
  });
});
