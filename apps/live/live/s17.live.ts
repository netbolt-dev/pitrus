// `pnpm --filter @pitrus/live s17`: the end criterion of S17 on the test Dokploy. Pitrus, built from
// the workspace, runs on localhost, a fresh installation for each access mode (sealed key, disposable key, by hand), as
// in the trial of S16 (live/s16.live.ts); a person at its interface (Chromium, with a passkey, in a time zone other
// than UTC) installs the agent of a database's server and protects the database. Rows are then written in three
// batches, a minute apart, and the person:
// - in English, restores the database to the minute after the first batch, reads one row in its summary, and
//   discards the restored database once its name is typed;
// - in French, picked in the interface, restores it to the minute after the second batch, reads two rows, and
//   discards it.
// Each restore is confirmed in local time and in UTC, and goes for the minute chosen, in UTC. After each restore, the
// trial counts the rows of the restored database itself, with SQL; after each discard, it finds the restored database
// gone from Dokploy. By hand, the person creates, fills, starts and deletes the restored database through Dokploy's
// API with the owner's key (src/by-hand.ts), from what the steps show, and pastes the summary task's logs. No secret
// the trial knows shows in the server's output, the chain keys go in one request per restore, and the page
// logs no error. Each mode puts away the compose services it created; the global setup deletes what is left, the
// restored databases a failed run left among them (their names derive from owners written in src/owners.ts), empties
// the step's folder of the bucket, and compares the inventories.
// PITRUS_LIVE_MODES runs some of the modes only, such as `manual` or `sealed,disposable`.
import { randomBytes } from "node:crypto";

import type { Secret } from "@pitrus/core";
import { expect as expectPage, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess, type TestAccess } from "../src/access.js";
import { stepBucketPrefix, testBucket } from "../src/bucket.js";
import { openPerson, type Person } from "../src/browser.js";
import { deleteCompose } from "../src/compose.js";
import { createDatabase } from "../src/databases.js";
import { record, servicesOf, testEnvironment, text, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage } from "../src/image.js";
import {
  createDisposableKey,
  finishProcedure,
  firstVisit,
  handOverKey,
  type Mode,
  settle,
  T,
} from "../src/interface.js";
import { enterByHand as enterDetailsByHand } from "../src/protection-gestures.js";
import { createdByTheTrial, ownersFile, ownersInPath, readOwners, writeOwners } from "../src/owners.js";
import {
  databaseNamed,
  discardRestored,
  dokployDatabase,
  ENGLISH,
  FRENCH,
  minuteAfter,
  protectedDatabaseId,
  type RestoreTexts,
  restoreToMinute,
  runSql,
  type SqlPlace,
  waitPast,
  windowReaches,
  writeRow,
} from "../src/restore-gestures.js";
import { accessMasks, maskText } from "../src/masking.js";
import { PitrusServer } from "../src/pitrus.js";
import { holdInterfaceTrial } from "../src/run-lock.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";

/** Each mode on a database of its own, of a version of its own. */
const MODES: readonly { readonly mode: Mode; readonly version: number }[] = [
  { mode: "sealed", version: 18 },
  { mode: "disposable", version: 16 },
  { mode: "manual", version: 17 },
];

/** The time zone of the person's browser: not UTC, so that the local minute and the UTC one differ. */
const TIME_ZONE = "America/Sao_Paulo";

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
  // One trial of the interface at a time on the machine, s16 or s17, whatever its prefix: both run a Pitrus server
  // on localhost and name their agents alike (src/run-lock.ts).
  releaseTrial = holdInterfaceTrial();
  access = readTestAccess();
  owner = ownerClient(access);
  member = memberClient(access);
  environmentId = await testEnvironment(member);
  const built = await buildImage(access, member, environmentId, AGENT_IMAGE, process.env.PITRUS_COMMIT);
  image = built.image;
  console.log(
    `Image ${image}, commit ${built.revision}${built.uncommittedChanges ? " (uncommitted changes left out)" : ""}`,
  );
  for (const { mode, version } of chosenModes()) {
    const name = `${prefix}${mode}-${String(version)}`;
    const postgresId = await createDatabase(owner, member, { environmentId, name, version });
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

/** The names of the compose services of the test environment. */
async function composeNames(): Promise<Map<string, string>> {
  const services = await servicesOf(owner, environmentId, "compose");
  return new Map(services.map((service) => [text(service, "name"), text(service, "composeId")]));
}

/** Where the trial runs its SQL, its jobs named for the run. */
function sqlPlace(): SqlPlace {
  return {
    owner,
    member,
    environmentId,
    jobPrefix: `${prefix}sql-${run}`,
    description: "Pitrus S17 tests: runs SQL in a test database, deleted after",
  };
}

/** Picks the language of the interface from its menu. */
async function pickLanguage(page: Page, texts: RestoreTexts): Promise<void> {
  await page.goto("/");
  await page.getByRole("combobox", { name: /^(Language|Langue)$/u }).click();
  await page.getByRole("option", { name: texts.language }).click();
  await expectPage(page.locator("html")).toHaveAttribute("lang", texts === FRENCH ? "fr" : "en");
}

describe.each(chosenModes())("in $mode mode", ({ mode, version }) => {
  it(`restores PostgreSQL ${String(version)} to a minute and discards it, in English and in French`, async () => {
    const postgresId = databases.get(mode);
    if (postgresId === undefined) throw new Error("The database was not created.");
    const name = `${prefix}${mode}-${String(version)}`;
    const storagePrefix = `${stepBucketPrefix(stepWord(prefix))}${mode}-${run}`;
    const place = { owner, environmentId };
    let before: ReadonlyMap<string, string> | undefined;
    let disposable: { readonly id: string; readonly key: Secret } | undefined;
    let server: PitrusServer | undefined;
    let person: Person | undefined;
    let succeeded = false;
    try {
      before = await composeNames();
      const mainPassword = text(await dokployDatabase(owner, postgresId), "databasePassword");
      if (mode === "disposable") disposable = await createDisposableKey(member, `${prefix}disposable-${run}`);
      server = await PitrusServer.start(image);
      person = await openPerson(
        server.origin,
        (path) => {
          writeOwners(ownersFile(stepWord(prefix)), ownersInPath(path));
        },
        { timezoneId: TIME_ZONE },
      );
      const { page } = person;
      await firstVisit(page, server.setupToken);
      await settle(page, mode, { ...testBucket(access), prefix: storagePrefix }, access.url, access.member);

      // The agent installed and the database protected, as in the trial of S16.
      const openProtection = async (): Promise<void> => {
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
      };
      await handOverKey(page, mode, disposable?.key);
      await openProtection();
      await page.getByRole("button", { name: T.install }).click();
      await finishProcedure(page, place, `${mode}: the installation`);
      await handOverKey(page, mode, disposable?.key);
      await openProtection();
      await expectPage(page.getByText(T.agentReady)).toBeVisible({ timeout: 30_000 });
      if (mode === "manual") await page.getByLabel(T.manual.mainPassword).fill(mainPassword);
      await page.getByRole("button", { name: T.protectSubmit }).click();
      await finishProcedure(page, place, `${mode}: the protection`);
      const databaseId = await protectedDatabaseId(page, name);

      // Three batches of rows, a minute apart, once the window has started: a restore to the minute after a batch
      // holds it and the batches before, never the next.
      const sqlAt = sqlPlace();
      await windowReaches(page, databaseId, new Date(0), `${mode}: the first full backup`);
      const first = await writeRow(sqlAt, postgresId, 1);
      const targetEnglish = minuteAfter(first);
      await waitPast(targetEnglish);
      const second = await writeRow(sqlAt, postgresId, 2);
      const targetFrench = minuteAfter(second);
      await waitPast(targetFrench);
      await writeRow(sqlAt, postgresId, 3);
      await windowReaches(page, databaseId, targetFrench, `${mode}: the log of the third batch`);
      console.log(
        `${mode}: rows committed at ${first.toISOString()} and ${second.toISOString()}; restores to ` +
          `${targetEnglish.toISOString()} and ${targetFrench.toISOString()}`,
      );

      for (const [texts, target, rows] of [
        [ENGLISH, targetEnglish, 1],
        [FRENCH, targetFrench, 2],
      ] as const) {
        const what = `${mode}, ${texts.language}`;
        if (texts === FRENCH) await pickLanguage(page, texts);
        await handOverKey(page, mode, disposable?.key, texts.procedure);

        // The restore, to the minute, confirmed in local time and in UTC; what the restored database holds, in its
        // summary and as its own SQL counts it.
        const restoredName = await restoreToMinute(page, {
          texts,
          target,
          timeZone: TIME_ZONE,
          place,
          what,
          rows,
          ...(mode === "manual" ? { mainPassword } : {}),
        });
        const planned = person.sent.filter((request) => request.path === "POST /api/restores").at(-1);
        expect(JSON.parse(planned?.body ?? "{}"), "the minute the restore went for").toMatchObject({
          target: target.toISOString(),
        });
        const restored = await databaseNamed(owner, environmentId, restoredName);
        if (restored === undefined) throw new Error(`${what}: ${restoredName} is not on Dokploy.`);
        const counted = await runSql(sqlAt, text(restored, "postgresId"), "SELECT count(*) FROM rows", "count");
        expect(counted, `${what}: the rows of the restored database`).toBe(String(rows));
        console.log(`${what}: ${restoredName} holds ${counted} row(s)`);

        // The discard, once the restored database's name is typed.
        await handOverKey(page, mode, disposable?.key, texts.procedure);
        await discardRestored(page, { texts, restoredName, place, what });
        expect(
          await databaseNamed(owner, environmentId, restoredName),
          `${what}: the restored database after its discard`,
        ).toBeUndefined();
      }

      // No secret the trial knows in the server's output; the chain keys in one request per restore; no
      // error in the page.
      const secrets = [access.member.reveal(), mainPassword, testBucket(access).secretKey.reveal(), "AGE-SECRET-KEY-"];
      if (disposable !== undefined) secrets.push(disposable.key.reveal());
      const leaks = server.output.filter((line) => secrets.some((secret) => line.includes(secret)));
      expect(leaks.length, "lines of the server's output that show a secret").toBe(0);
      expect(
        person.sent.filter((request) => request.body.includes("AGE-SECRET-KEY-")).map((request) => request.path),
        "the requests that carry chain keys",
      ).toEqual([
        expect.stringMatching(/^POST \/api\/procedures\/[a-z0-9]+\/chain-keys$/u),
        expect.stringMatching(/^POST \/api\/procedures\/[a-z0-9]+\/chain-keys$/u),
      ]);
      expect(person.problems, "errors of the page").toEqual([]);
      succeeded = true;
    } finally {
      if (!succeeded && server !== undefined) {
        // What the server said of the failure, its warnings and errors, the test access and the mode's secrets masked.
        const masks = [
          ...accessMasks(access),
          ...(disposable === undefined ? [] : [{ value: disposable.key.reveal(), label: "[disposable-key]" }]),
        ];
        const said = server.output.filter((line) => /\b(WARN|ERROR)\b/u.test(line)).slice(-40);
        console.log(`${mode}: the server's warnings and errors\n${maskText(said.join("\n"), masks)}`);
      }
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
        steps.push({
          what: "the disposable key",
          run: async () => {
            await member
              .post("user.deleteApiKey", { apiKeyId })
              .catch(() => owner.post("user.deleteApiKey", { apiKeyId }));
          },
        });
      }
      await runEveryStep(steps).catch((error: unknown) => {
        if (succeeded) throw error;
        console.log((error as Error).message);
      });
    }
  });
});

/** The manual details of a database, as the person reads them on the platform (src/protection-gestures.ts). */
async function enterByHand(page: Page, postgresId: string): Promise<void> {
  await enterDetailsByHand(page, access, postgresId);
}

/**
 * Deletes the compose services the mode created: new since it started, and named for this step or for an owner it
 * wrote down. A service a neighbouring trial created meanwhile is never one of them.
 */
async function putAway(before: ReadonlyMap<string, string>): Promise<void> {
  const owners = readOwners(ownersFile(stepWord(prefix)));
  for (const [name, composeId] of await composeNames()) {
    if (!createdByTheTrial(name, before, prefix, owners)) continue;
    console.log(`Deleting ${name}`);
    try {
      const appName = text(record(await owner.get("compose.one", { composeId }), "compose service"), "appName");
      await deleteCompose(owner, { composeId, appName });
    } catch (error) {
      console.log(`${name} could not be deleted: ${(error as Error).message}`);
    }
  }
}
