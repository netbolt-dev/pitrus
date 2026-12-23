// `pnpm --filter @pitrus/live s18`: the end criterion of S18 on the test Dokploy. Pitrus, built from
// the workspace, runs on localhost, a fresh installation for each access mode (sealed key, disposable key, by hand), as
// in the trials of S16 and S17; a person at its interface (Chromium, with a passkey) installs the agent of a database's
// server and protects the database. Then, in each mode:
// - a row is written, then a table and a second row after the next minute; the database is restored to that minute;
// - the restored database is copied back into the original from its row: the check shows the table it removes, the
//   warnings show, the person types the original's name, stops and restarts their applications. The original then
//   holds the first row only, without the table;
// - a third row is written in the original, which is restored to the minute after it: two rows (the new restore after
//   the copy back). The first restored database is discarded;
// - the applications are pointed at the second restored database, the original stopped: the original is abandoned
//   and the copy protected. The original, started again by the trial, has no replication slot left;
// - a fourth row is written in the copy, which is restored to the minute after it: three rows (the new restore after
//   the repoint, from the copy's own chain). That restored database is discarded, then the working database too, the
//   agent letting it go first.
// After each restore the trial counts the rows of the restored database itself, with SQL. By hand, the person applies
// each step through Dokploy's API with the owner's key (src/by-hand.ts), from what the steps show, and pastes the logs
// of the summary and of the check. No secret the trial knows shows in the server's output, and the page logs no error.
// Each mode puts away the compose services it created; the global setup deletes what is left, the databases restored
// by a failed run among them, empties the step's folder of the bucket, and compares the inventories.
// The databases stay small: a restore reads a full backup and a few segments. Each restore's inputs (ADR 0040) are read
// in the bucket while it runs, and found gone once it ends: the trial prints, for each, its steps and the number of
// objects its fetch task reads.
// PITRUS_LIVE_MODES runs some of the modes only, such as `manual` or `sealed,disposable`. PITRUS_LIVE_SERVER, the name
// of a remote server of the test Dokploy, puts the image's build, the databases, the agent and the jobs there.
import { randomBytes } from "node:crypto";

import { databaseRef, restoreInputsKey, type Secret } from "@pitrus/core";
import type { S3ObjectStorage } from "@pitrus/storage-s3";
import { DokployPlatform } from "@pitrus/platform-dokploy";
import { expect as expectPage, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess, type TestAccess } from "../src/access.js";
import { bucketStorage, stepBucketPrefix, testBucket } from "../src/bucket.js";
import { openPerson, type Person } from "../src/browser.js";
import { deleteCompose, runOnce } from "../src/compose.js";
import { createDatabase } from "../src/databases.js";
import { type Json, record, servicesOf, sleep, testEnvironment, text, waitFor } from "../src/dokploy.js";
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
import { accessMasks, maskText } from "../src/masking.js";
import { createdByTheTrial, ownersFile, ownersInPath, readOwners, writeOwners } from "../src/owners.js";
import { PitrusServer } from "../src/pitrus.js";
import { protectedRow } from "../src/protection-gestures.js";
import { holdInterfaceTrial } from "../src/run-lock.js";
import { liveServer } from "../src/server.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { copyBack, repoint, restoredRow, SWITCHOVER_TEXTS } from "../src/switchover-gestures.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";

/** Each mode on a database of its own, of a version of its own. */
const MODES: readonly { readonly mode: Mode; readonly version: number }[] = [
  { mode: "sealed", version: 17 },
  { mode: "disposable", version: 15 },
  { mode: "manual", version: 18 },
];

/** The texts of the switchovers the person reads, in English (apps/web/src/i18n/en.ts). */
const S = {
  day: "Day",
  time: "Time",
  mainPassword: "Main password",
  kindRestore: "Restoring a database",
  kindDiscard: "Discarding a restored database",
  discardConfirm: "Discard the restored database",
  stateAbandoned: SWITCHOVER_TEXTS.stateAbandoned,
};

/** The modes this run tries. */
function chosenModes(): typeof MODES {
  const asked = process.env.PITRUS_LIVE_MODES?.split(",").map((item) => item.trim());
  if (asked === undefined) return MODES;
  const unknown = asked.filter((item) => !MODES.some((entry) => entry.mode === item));
  if (unknown.length > 0) throw new Error(`PITRUS_LIVE_MODES names modes that do not exist: ${unknown.join(", ")}.`);
  return MODES.filter((entry) => asked.includes(entry.mode));
}

const MINUTE = 60_000;
const prefix = stepPrefix();
const run = randomBytes(3).toString("hex");
let access: TestAccess;
let owner: LiveClient;
let member: LiveClient;
let environmentId: string;
let serverId: string | undefined;
let image: string;
/** The databases of the trial, by mode: their `postgresId`. The global setup deletes them, their volumes emptied. */
const databases = new Map<Mode, string>();

let releaseTrial: (() => void) | undefined;

beforeAll(async () => {
  // One trial of the interface at a time on the machine: they run a Pitrus server on localhost and name their agents
  // alike (src/run-lock.ts).
  releaseTrial = holdInterfaceTrial();
  access = readTestAccess();
  owner = ownerClient(access);
  member = memberClient(access);
  environmentId = await testEnvironment(member);
  serverId = await liveServer(owner, member);
  const recipe = serverId === undefined ? AGENT_IMAGE : onRemoteServer(AGENT_IMAGE, serverId);
  const built = await buildImage(access, member, environmentId, recipe, process.env.PITRUS_COMMIT);
  image = built.image;
  console.log(
    `Image ${image}, commit ${built.revision}${built.uncommittedChanges ? " (uncommitted changes left out)" : ""}` +
      (serverId === undefined ? "" : ", on the remote server"),
  );
  for (const { mode, version } of chosenModes()) {
    const name = `${prefix}${mode}-${String(version)}`;
    const postgresId = await createDatabase(owner, member, {
      environmentId,
      name,
      version,
      ...(serverId === undefined ? {} : { serverId }),
    });
    await waitFor(`${name} to run`, async () => ((await running(postgresId)) ? true : undefined), {
      timeoutMs: 600_000,
    });
    databases.set(mode, postgresId);
  }
});

afterAll(() => {
  releaseTrial?.();
});

/** A database as the owner reads it on Dokploy. */
async function dokployDatabase(postgresId: string): Promise<Json> {
  return record(await owner.get("postgres.one", { postgresId }), "database");
}

/** Whether Dokploy runs a database. */
async function running(postgresId: string): Promise<boolean> {
  return (await dokployDatabase(postgresId)).applicationStatus === "done";
}

/** The database of a name in the test environment, if there is one. */
async function databaseNamed(name: string): Promise<Json | undefined> {
  return (await servicesOf(owner, environmentId, "postgres")).find((service) => text(service, "name") === name);
}

/** The names of the compose services of the test environment. */
async function composeNames(): Promise<Map<string, string>> {
  const services = await servicesOf(owner, environmentId, "compose");
  return new Map(services.map((service) => [text(service, "name"), text(service, "composeId")]));
}

/**
 * Runs one SQL statement in a database through its main account, from a job on the database's own image on the
 * platform's network of its server, and returns its answer on one line. The password goes through the job's
 * environment.
 */
async function sql(postgresId: string, statement: string, what: string): Promise<string> {
  const database = await dokployDatabase(postgresId);
  const host = text(database, "appName");
  const user = text(database, "databaseUser");
  const name = text(database, "databaseName");
  const script =
    `i=0; until pg_isready -q -h ${host} -U ${user} -d ${name} || [ "$i" -ge 180 ]; do i=$((i + 1)); sleep 1; done; ` +
    `printf 'sql-answer %s\\n' "$(psql -X -q -At -v ON_ERROR_STOP=1 -h ${host} -U ${user} -d ${name} -c "$SQL" | ` +
    `tr '\\n' ' ')"`;
  const lines = await runOnce(member, {
    environmentId,
    ...(serverId === undefined ? {} : { serverId }),
    name: `${prefix}sql-${what}-${run}`,
    description: "Pitrus S18 tests: runs SQL in a test database, deleted after",
    composeFile: [
      "services:",
      "  sql:",
      `    image: ${JSON.stringify(text(database, "dockerImage"))}`,
      '    restart: "no"',
      "    environment:",
      '      SQL: "${SQL}"',
      '      PGPASSWORD: "${PGPASSWORD}"',
      `    command: ["sh", "-c", ${JSON.stringify(script.replaceAll("$", "$$$$"))}]`,
      "    networks: [dokploy-network]",
      "networks:",
      "  dokploy-network:",
      "    external: true",
      "",
    ].join("\n"),
    env: [`SQL=${JSON.stringify(statement)}`, `PGPASSWORD=${JSON.stringify(text(database, "databasePassword"))}`].join(
      "\n",
    ),
    container: "sql",
    timeoutMs: 600_000,
  });
  const answer = lines.find((line) => line.startsWith("sql-answer "));
  if (answer === undefined) throw new Error(`No answer from the database for ${what}:\n${lines.join("\n")}`);
  return answer.slice("sql-answer ".length).trim();
}

/** Writes one row, after a statement if any, and returns the time of its commit. */
async function writeRow(postgresId: string, batch: number, before = ""): Promise<Date> {
  const answer = await sql(
    postgresId,
    "CREATE TABLE IF NOT EXISTS rows (id bigserial PRIMARY KEY, batch int NOT NULL, at timestamptz NOT NULL); " +
      before +
      `INSERT INTO rows (batch, at) VALUES (${String(batch)}, clock_timestamp()) ` +
      "RETURNING (extract(epoch FROM at) * 1000)::bigint",
    `write-${String(batch)}`,
  );
  return new Date(Number(answer.split(" ").at(-1)));
}

/** The batches of the rows of a database, in order, as its own SQL reads them. */
async function batches(postgresId: string, what: string): Promise<string> {
  return sql(postgresId, "SELECT string_agg(batch::text, ',' ORDER BY batch) FROM rows", what);
}

/** The first whole minute after an instant: a restore to it holds every commit before the instant. */
function minuteAfter(at: Date): Date {
  return new Date(Math.floor(at.getTime() / MINUTE) * MINUTE + MINUTE);
}

/** Waits past the minute after an instant, so that what is written next falls after it. */
async function pastMinuteAfter(at: Date): Promise<Date> {
  const target = minuteAfter(at);
  await sleep(Math.max(0, target.getTime() + 5000 - Date.now()));
  return target;
}

/** The end of a database's restore window as the monitoring of Pitrus reads it, the repository read again first. */
async function windowEnd(page: Page, databaseId: string): Promise<Date | undefined> {
  // The restore screen asks for a reading of the repository each time it opens.
  await page.goto(`/databases/${databaseId}/restore`);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const view = (await (await page.request.get("/api/monitoring")).json()) as {
    // No window, `null`, until the first full backup of the database ends.
    agents?: { databases: { database: string; window: { end: string }[] | null }[] }[];
  };
  const ends = (view.agents ?? [])
    .flatMap((agent) => agent.databases)
    .filter((database) => database.database === databaseId)
    .flatMap((database) => (database.window ?? []).map((range) => Date.parse(range.end)));
  return ends.length === 0 ? undefined : new Date(Math.max(...ends));
}

/** Waits until the restore window reaches an instant. */
async function windowReaches(page: Page, databaseId: string, at: Date, what: string): Promise<void> {
  const deadline = Date.now() + 1_200_000;
  for (;;) {
    const end = await windowEnd(page, databaseId);
    if (end !== undefined && end.getTime() >= at.getTime()) return;
    if (Date.now() > deadline) {
      throw new Error(`The restore window did not reach ${at.toISOString()} for ${what} (end: ${String(end)}).`);
    }
    await sleep(20_000);
  }
}

/** Types a minute in the date-time picker, in the person's time zone, which is the machine's. */
async function chooseMinute(page: Page, at: Date): Promise<void> {
  const day = page.getByRole("group", { name: S.day });
  for (const [part, typed] of [
    ["month", at.getMonth() + 1],
    ["day", at.getDate()],
    ["year", at.getFullYear()],
  ] as const) {
    await day.locator(`[data-reka-date-field-segment="${part}"]`).focus();
    await page.keyboard.type(String(typed));
  }
  const time = page.getByRole("group", { name: S.time });
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type(String(at.getHours()).padStart(2, "0"));
  await time.locator('[data-reka-time-field-segment="minute"]').focus();
  await page.keyboard.type(String(at.getMinutes()).padStart(2, "0"));
}

/** What a restore's inputs list: the objects its fetch task reads, their bytes, and the engine's files. */
interface InputsSeen {
  readonly objects: number;
  readonly bytes: number;
  readonly files: number;
}

/**
 * Reads a restore's inputs in the repository while it runs, every few seconds until they show (ADR 0040): they hold no
 * secret, only keys, sizes and digests, of which the trial keeps counts. `stop` gives what was seen, if anything.
 */
function watchInputs(
  storage: S3ObjectStorage,
  restore: string,
): { readonly stop: () => Promise<InputsSeen | undefined> } {
  // Changed by `stop`, while the loop awaits: an object, which the type checker does not narrow.
  const watch: { going: boolean; seen?: InputsSeen } = { going: true };
  const watching = (async () => {
    while (watch.going && watch.seen === undefined) {
      try {
        const found = await storage.get(restoreInputsKey(restore));
        if (found !== undefined) {
          const inputs = JSON.parse(await new Response(found.content).text()) as {
            objects: { size: number }[];
            files: unknown[];
          };
          watch.seen = {
            objects: inputs.objects.length,
            bytes: inputs.objects.reduce((sum, object) => sum + object.size, 0),
            files: inputs.files.length,
          };
        }
      } catch (error) {
        console.log(`The inputs of ${restore} could not be read yet (${(error as Error).name}).`);
      }
      if (watch.seen === undefined) await sleep(3000);
    }
  })();
  return {
    stop: async () => {
      watch.going = false;
      await watching;
      return watch.seen;
    },
  };
}

/** The identifier Pitrus gives a protected database of a name. */
async function protectedId(page: Page, name: string): Promise<string> {
  const id = await page.evaluate(async (wanted) => {
    const answer = (await (await fetch("/api/databases")).json()) as { databases: { id: string; name: string }[] };
    return answer.databases.find((database) => database.name === wanted)?.id;
  }, name);
  if (id === undefined) throw new Error(`Pitrus does not list ${name} among the protected databases.`);
  return id;
}

/** The row of a database of a name in a table of the databases' screen. */
function rowOf(page: Page, table: "databases" | "restored-databases", name: string) {
  return table === "databases" ? protectedRow(page, name) : restoredRow(page, name);
}

describe.each(chosenModes())("in $mode mode", ({ mode, version }) => {
  it(`copies back, then repoints, PostgreSQL ${String(version)}, a restore to the minute after each`, async () => {
    const postgresId = databases.get(mode);
    if (postgresId === undefined) throw new Error("The database was not created.");
    const name = `${prefix}${mode}-${String(version)}`;
    const storagePrefix = `${stepBucketPrefix(stepWord(prefix))}${mode}-${run}`;
    const place = { owner, environmentId };
    const repository = bucketStorage(testBucket(access), `${storagePrefix}/`);
    let before: ReadonlyMap<string, string> | undefined;
    let disposable: { readonly id: string; readonly key: Secret } | undefined;
    let server: PitrusServer | undefined;
    let person: Person | undefined;
    let succeeded = false;
    try {
      before = await composeNames();
      const mainPassword = text(await dokployDatabase(postgresId), "databasePassword");
      if (mode === "disposable") disposable = await createDisposableKey(member, `${prefix}disposable-${run}`);
      server = await PitrusServer.start(image);
      person = await openPerson(server.origin, (path) => {
        writeOwners(ownersFile(stepWord(prefix)), ownersInPath(path));
      });
      const { page } = person;
      const key = async (): Promise<void> => handOverKey(page, mode, disposable?.key);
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
      await key();
      await openProtection();
      await page.getByRole("button", { name: T.install }).click();
      await finishProcedure(page, place, `${mode}: the installation`);
      await key();
      await openProtection();
      await expectPage(page.getByText(T.agentReady)).toBeVisible({ timeout: 30_000 });
      if (mode === "manual") await page.getByLabel(T.manual.mainPassword).fill(mainPassword);
      await page.getByRole("button", { name: T.protectSubmit }).click();
      await finishProcedure(page, place, `${mode}: the protection`);
      const originalId = await protectedId(page, name);

      /** Restores a protected database to a minute, counts its batches with SQL, and gives the restored name. */
      const restore = async (databaseId: string, target: Date, expected: string, what: string): Promise<string> => {
        await key();
        await page.goto(`/databases/${databaseId}/restore`);
        await expectPage(page.getByTestId("restore-window")).toBeVisible({ timeout: 30_000 });
        await chooseMinute(page, target);
        await expectPage(page.getByTestId("restore-in-gap")).toHaveCount(0);
        if (mode === "manual") await page.getByLabel(S.mainPassword).fill(mainPassword);
        await page.getByTestId("restore-submit").click();
        await page.getByRole("dialog").getByTestId("restore-confirm").click();
        await expectPage(page.getByRole("heading", { name: S.kindRestore })).toBeVisible({ timeout: 30_000 });
        const procedure = new URL(page.url()).pathname.split("/").at(-1) ?? "";
        const inputs = watchInputs(repository, procedure);
        try {
          await finishProcedure(page, place, `${mode}: ${what}`);
        } finally {
          const seen = await inputs.stop();
          const view = (await (await page.request.get(`/api/procedures/${procedure}`)).json()) as {
            finished: { id: string; skipped?: boolean }[];
          };
          const steps = view.finished.map((step) => (step.skipped === true ? `(${step.id})` : step.id)).join(", ");
          console.log(
            `${mode}: ${what}: steps ${steps}; ` +
              (seen === undefined
                ? "its inputs were never seen"
                : `${String(seen.objects)} objects read (${String(seen.bytes)} bytes), ${String(seen.files)} files`),
          );
          expect(seen, `${mode}: the inputs of ${what}`).toBeDefined();
        }
        expect(await repository.stat(restoreInputsKey(procedure)), `${mode}: the inputs after ${what}`).toBeUndefined();
        const restoredName = (await page.getByTestId("restored-name").textContent())?.trim() ?? "";
        const restored = await databaseNamed(restoredName);
        if (restored === undefined) throw new Error(`${mode}: ${restoredName} is not on Dokploy.`);
        const found = await batches(text(restored, "postgresId"), "count");
        expect(found, `${mode}: the rows of ${what}`).toBe(expected);
        console.log(`${mode}: ${what} gave ${restoredName}, holding the batches ${found}`);
        return restoredName;
      };

      /** Discards a restored database from its row, once its name is typed. */
      const discard = async (restoredName: string, what: string): Promise<void> => {
        await key();
        await page.goto("/databases");
        await rowOf(page, "restored-databases", restoredName).getByTestId("discard").click();
        const confirmation = page.getByRole("alertdialog");
        await confirmation.getByRole("textbox").fill(restoredName);
        await confirmation.getByRole("button", { name: S.discardConfirm }).click();
        await expectPage(page.getByRole("heading", { name: S.kindDiscard })).toBeVisible({ timeout: 30_000 });
        await finishProcedure(page, place, `${mode}: ${what}`);
        expect(await databaseNamed(restoredName), `${mode}: ${restoredName} after its discard`).toBeUndefined();
      };

      // A first row, then a table and a second row after the next minute: the restore to that minute holds the first.
      await windowReaches(page, originalId, new Date(0), `${mode}: the first full backup`);
      const first = await writeRow(postgresId, 1);
      const beforeLater = await pastMinuteAfter(first);
      await writeRow(postgresId, 2, "CREATE TABLE later (id int); ");
      await windowReaches(page, originalId, beforeLater, `${mode}: the log of the first row`);
      const firstCopy = await restore(originalId, beforeLater, "1", "the restore before the copy back");

      // The copy back: the check shows the table it removes, the warnings show, the name is typed.
      await copyBack(page, {
        place,
        restoredName: firstCopy,
        originalName: name,
        what: mode,
        handOver: key,
        removed: "later",
      });
      expect(await batches(postgresId, "after-copy-back"), `${mode}: the original after the copy back`).toBe("1");
      expect(
        await sql(postgresId, "SELECT to_regclass('later') IS NULL", "later-gone"),
        `${mode}: the table the copy back removes`,
      ).toBe("t");
      await discard(firstCopy, "the discard of the copy copied back");

      // A third row in the original: the restore to the minute after it holds the first and the third.
      const third = await writeRow(postgresId, 3);
      const afterThird = await pastMinuteAfter(third);
      await windowReaches(page, originalId, afterThird, `${mode}: the log after the copy back`);
      const secondCopy = await restore(originalId, afterThird, "1,3", "the restore after the copy back");

      // The repoint, the original stopped: abandoned, the copy protected as the working database.
      await repoint(page, { place, restoredName: secondCopy, originalName: name, what: mode, handOver: key });
      expect(await running(postgresId), `${mode}: the original after the repoint`).toBe(false);

      // The original, started again by the trial, kept its data and has no replication slot left.
      await owner.post("postgres.deploy", { postgresId }, 900_000);
      await waitFor(`${name} to run again`, async () => ((await running(postgresId)) ? true : undefined), {
        timeoutMs: 600_000,
      });
      expect(
        await sql(postgresId, "SELECT count(*) FROM pg_replication_slots", "slots"),
        `${mode}: the replication slots of the original after the repoint`,
      ).toBe("0");
      expect(await batches(postgresId, "original-kept"), `${mode}: the original's data`).toBe("1,3");
      await owner.post("postgres.stop", { postgresId }, 900_000);

      // A fourth row in the copy: the restore to the minute after it, from the copy's own chain, holds three rows.
      const copied = await databaseNamed(secondCopy);
      if (copied === undefined) throw new Error(`${mode}: ${secondCopy} is not on Dokploy.`);
      const copyId = await protectedId(page, secondCopy);
      await windowReaches(page, copyId, new Date(0), `${mode}: the copy's first full backup`);
      const fourth = await writeRow(text(copied, "postgresId"), 4);
      const afterFourth = await pastMinuteAfter(fourth);
      await windowReaches(page, copyId, afterFourth, `${mode}: the copy's log`);
      const thirdCopy = await restore(copyId, afterFourth, "1,3,4", "the restore after the repoint");
      await discard(thirdCopy, "the discard of the copy of the working database");
      await discard(secondCopy, "the discard of the working database");
      await page.goto("/databases");
      await expectPage(rowOf(page, "databases", secondCopy).getByText(S.stateAbandoned)).toBeVisible({
        timeout: 30_000,
      });

      // No secret the trial knows in the server's output; no error in the page.
      const secrets = [access.member.reveal(), mainPassword, testBucket(access).secretKey.reveal(), "AGE-SECRET-KEY-"];
      if (disposable !== undefined) secrets.push(disposable.key.reveal());
      const leaks = server.output.filter((line) => secrets.some((secret) => line.includes(secret)));
      expect(leaks.length, "lines of the server's output that show a secret").toBe(0);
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

/** The manual details of a database, as the person reads them on the platform. */
async function enterByHand(page: Page, postgresId: string): Promise<void> {
  const details = await new DokployPlatform({ url: access.url })
    .open(access.owner)
    .readDatabase({ ref: databaseRef(`postgres:${postgresId}`) });
  if (details === undefined) throw new Error("The owner does not see the database.");
  await openDatabases(page);
  await page.getByRole("link", { name: T.addManual }).click();
  const form = page.getByTestId("manual-details");
  // Come back after the installation of the agent, the details entered before are kept in the tab's memory, and the
  // screen checks them again at once: nothing to enter.
  await expectPage(form.or(page.getByText(T.agentReady))).toBeVisible({ timeout: 30_000 });
  if (!(await form.isVisible())) return;
  const startup = details.startup.channel === "arguments" ? details.startup : undefined;
  await form.getByLabel(T.manual.name, { exact: true }).fill(details.name);
  await form.getByLabel(T.manual.ref).fill(details.ref);
  await form.getByLabel(T.manual.image).fill(details.image);
  await form.getByLabel(T.manual.server, { exact: true }).fill(details.server);
  await form.getByLabel(T.manual.placeRef, { exact: true }).fill(details.placeRef ?? "");
  await form.getByLabel(T.manual.host).fill(details.host);
  await form.getByLabel(T.manual.port).fill(String(details.port));
  await form.getByLabel(T.manual.mainUser).fill(details.mainUser);
  await form.getByLabel(T.manual.dataPath).fill(details.dataPath);
  await form.getByLabel(T.manual.dataVolume).fill(details.dataVolumes[0] ?? "");
  await form.getByLabel(T.manual.command).fill((startup?.command ?? []).join("\n"));
  await form.getByLabel(T.manual.arguments).fill((startup?.arguments ?? []).join("\n"));
  if (details.onPlatformNetwork === true) await form.getByLabel(T.manual.onNetwork).check();
  await form.getByRole("button", { name: T.manual.check }).click();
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
