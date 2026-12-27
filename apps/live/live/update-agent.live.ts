// `pnpm --filter @pitrus/live update-agent`: an agent already installed, updated from the interface on the test Dokploy
// (docs/adr/0059). Pitrus, built from the workspace, runs on localhost and first installs the published agent of the
// catalog's version, as an installation made with that version would have; a person at its interface (Chromium, with a
// passkey) protects a database, in which a job then writes a row every second. Pitrus starts again on the same tool
// data with the image of the commit, as after its own update, and the person, at the interface:
// - updates the agent, and goes back to the former version while the new one is waited for: the published agent runs
//   again on the volume the new one wrote on;
// - updates it again, up to its end: the agent runs the image of the commit;
// - restores the database to the first whole minute after, and discards the restored database. The restore replays the
//   log written while the agent was stopped, three times over: every row committed before the minute is there, and
//   the window shows no gap; the rows written every second show that the database never stopped;
// - with a key, updates it to an image that does not exist: the deployment fails, the agent keeps running, and the
//   person goes back from the procedure that stopped.
// By hand, each step is applied through Dokploy's API with the owner's key (src/by-hand.ts), from what it shows. No
// secret the trial knows shows in the server's output, and the page logs no error.
// PITRUS_LIVE_MODES runs some of the modes only: `sealed`, `manual`.
import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess, type TestAccess } from "../src/access.js";
import { openPerson, type Person } from "../src/browser.js";
import { stepBucketPrefix, testBucket } from "../src/bucket.js";
import { imageOf, readBlueprint } from "../src/catalog.js";
import { composeService, containers, deleteCompose } from "../src/compose.js";
import { createDatabase } from "../src/databases.js";
import { record, servicesOf, testEnvironment, text, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage } from "../src/image.js";
import { finishProcedure, firstVisit, handOverKey, settle } from "../src/interface.js";
import { accessMasks, maskText } from "../src/masking.js";
import { createdByTheTrial, ownersFile, ownersInPath, readOwners, writeOwners } from "../src/owners.js";
import { PitrusServer } from "../src/pitrus.js";
import { type Access, installAgent, protectDatabase } from "../src/protection-gestures.js";
import {
  databaseNamed,
  discardRestored,
  dokployDatabase,
  ENGLISH,
  minuteAfter,
  protectedDatabaseId,
  restoreToMinute,
  runSql,
  type SqlPlace,
  waitPast,
  windowReaches,
  writeRow,
} from "../src/restore-gestures.js";
import { holdInterfaceTrial } from "../src/run-lock.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";
import { askAgentUpdate, goBack, UNTIL_BACK, untilState, UPDATE } from "../src/update-gestures.js";

const MODES = ["sealed", "manual"] as const;
const TIME_ZONE = "America/Sao_Paulo";

/** The modes this run tries. */
function chosenModes(): readonly (typeof MODES)[number][] {
  const asked = process.env.PITRUS_LIVE_MODES?.split(",").map((item) => item.trim());
  if (asked === undefined) return MODES;
  const unknown = asked.filter((item) => !MODES.some((mode) => mode === item));
  if (unknown.length > 0) throw new Error(`PITRUS_LIVE_MODES names modes this trial lacks: ${unknown.join(", ")}.`);
  return MODES.filter((mode) => asked.includes(mode));
}

/** The published agent of the catalog's version, as its interface installs it. */
function publishedAgent(): string {
  const server = imageOf(readBlueprint().compose).split("@")[0] ?? "";
  return server.replace("/pitrus-server:", "/pitrus-agent:");
}

/**
 * Writes a row every second, on the half second, each in a transaction of its own, for nine minutes or until the table
 * `written` exists: no commit falls on the whole minute a restore goes for.
 */
const WRITES =
  "DO 'BEGIN FOR i IN 1..540 LOOP EXIT WHEN to_regclass(''written'') IS NOT NULL; " +
  "INSERT INTO rows (batch, at) VALUES (2, clock_timestamp()); COMMIT; " +
  "PERFORM pg_sleep(1.5 - mod(extract(epoch FROM clock_timestamp()), 1)); END LOOP; END'";

const prefix = stepPrefix();
const run = randomBytes(3).toString("hex");
let access: TestAccess;
let owner: LiveClient;
let member: LiveClient;
let environmentId: string;
let newer: string;
const databases = new Map<string, string>();
let releaseTrial: (() => void) | undefined;

beforeAll(async () => {
  // One trial of the interface at a time on the machine (src/run-lock.ts).
  releaseTrial = holdInterfaceTrial();
  access = readTestAccess();
  owner = ownerClient(access);
  member = memberClient(access);
  environmentId = await testEnvironment(member);
  const built = await buildImage(access, member, environmentId, AGENT_IMAGE, process.env.PITRUS_COMMIT);
  newer = built.image;
  console.log(
    `From ${publishedAgent()} to ${newer}, commit ${built.revision}` +
      (built.uncommittedChanges ? " (uncommitted changes left out)" : ""),
  );
  for (const mode of chosenModes()) {
    const postgresId = await createDatabase(owner, member, { environmentId, name: `${prefix}${mode}-18`, version: 18 });
    await waitFor(
      `the database of the ${mode} mode to run`,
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

/** The image an agent runs, read from its one container on Dokploy, which runs. */
async function runningImage(agent: string): Promise<string> {
  const composeId = [...(await composeNames())].find(([name]) => name.endsWith(agent))?.[1];
  if (composeId === undefined) throw new Error("The agent has no service.");
  const found = [...(await containers(owner, await composeService(owner, composeId))).values()];
  expect(
    found.map((container) => container.state),
    "the agent's containers",
  ).toEqual(["running"]);
  const inspected = record(
    await owner.get("docker.getConfig", { containerId: text(found[0] ?? {}, "containerId") }),
    "container",
  );
  return text(record(inspected.Config, "container's configuration"), "Image");
}

describe.each(chosenModes())("in %s mode", (mode) => {
  it("updates an agent already installed, goes back, and restores through the updates", async () => {
    const postgresId = databases.get(mode);
    if (postgresId === undefined) throw new Error("The database was not created.");
    const name = `${prefix}${mode}-18`;
    const place = { owner, environmentId };
    const person: Access = { mode, test: access, place };
    const sqlAt: SqlPlace = {
      owner,
      member,
      environmentId,
      jobPrefix: `${prefix}sql-${mode}-${run}`,
      description: "Pitrus tests of an agent's update: runs SQL in a test database, deleted after",
    };
    const owners = ownersFile(stepWord(prefix));
    let before: ReadonlyMap<string, string> | undefined;
    let server: PitrusServer | undefined;
    let browser: Person | undefined;
    let succeeded = false;
    try {
      before = await composeNames();
      const mainPassword = text(await dokployDatabase(owner, postgresId), "databasePassword");
      server = await PitrusServer.start(publishedAgent());
      browser = await openPerson(
        server.origin,
        (path) => {
          writeOwners(owners, ownersInPath(path));
        },
        { timezoneId: TIME_ZONE },
      );
      const { page } = browser;
      await firstVisit(page, server.setupToken);
      const storage = { ...testBucket(access), prefix: `${stepBucketPrefix(stepWord(prefix))}${mode}-${run}` };
      await settle(page, mode, storage, access.url, access.member);
      await installAgent(page, person, { name, postgresId });
      await protectDatabase(page, person, { name, postgresId }, mode === "manual" ? { mainPassword } : {});
      const databaseId = await protectedDatabaseId(page, name);
      const { agents } = (await page.evaluate(async () => (await fetch("/api/agents")).json())) as {
        agents: { id: string }[];
      };
      const agent = agents[0]?.id ?? "";
      expect(await runningImage(agent)).toBe(publishedAgent());
      await windowReaches(page, databaseId, new Date(0), `${mode}: the first full backup`);
      const first = await writeRow(sqlAt, postgresId, 1);

      // Pitrus as after its own update: the same tool data, another agent to install. The keys it held are forgotten.
      const writing = runSql(sqlAt, postgresId, WRITES, "writes");
      // Awaited once stopped; a failure before is told there, not as a rejection nobody handles.
      writing.catch(() => undefined);
      const handOver = (): Promise<void> => handOverKey(page, mode, undefined);
      const running = server;
      const restart = async (image: string): Promise<void> => {
        // Left open, a page would ask a server that is stopped, and log it.
        await page.goto("about:blank");
        await running.restart(image);
        await handOver();
      };
      await restart(newer);
      await askAgentUpdate(page, agent);
      if (mode === "manual") {
        // By hand, the person applies the step, then does not wait for the new version.
        await finishProcedure(page, place, `${mode}: the update, given up`, {
          ...UNTIL_BACK,
          finished: UPDATE.waiting,
        });
      } else {
        await untilState(page, UPDATE.waiting, `${mode}: the update, given up`);
      }
      expect(await runningImage(agent), "the image of the new version").toBe(newer);
      await goBack(page);
      await finishProcedure(page, place, `${mode}: the way back`, UNTIL_BACK, undefined, { handOver });
      expect(await runningImage(agent), "the image of the former version").toBe(publishedAgent());

      await askAgentUpdate(page, agent);
      await finishProcedure(page, place, `${mode}: the update`, undefined, undefined, { handOver });
      expect(await runningImage(agent), "the image of the new version").toBe(newer);

      // The restore, to the first whole minute after the update.
      const target = minuteAfter(new Date());
      await waitPast(target);
      await runSql(sqlAt, postgresId, "CREATE TABLE written ()", "stop");
      await writing;
      const until = `at <= to_timestamp(${String(target.getTime() / 1000)})`;
      const rows = Number(await runSql(sqlAt, postgresId, `SELECT count(*) FROM rows WHERE ${until}`, "expected"));
      const longest = Number(
        await runSql(
          sqlAt,
          postgresId,
          "SELECT max(extract(epoch FROM gap)) FROM (SELECT at - lag(at) OVER (ORDER BY at) AS gap FROM rows " +
            "WHERE batch = 2) gaps",
          "longest-gap",
        ),
      );
      expect(longest, "the longest time between two rows, in seconds").toBeLessThan(5);
      const ranges = await windowReaches(page, databaseId, target, `${mode}: the minute after the update`);
      expect(
        ranges.filter((range) => range.end > first.getTime()),
        "the window from the first row on, in one range",
      ).toEqual([expect.objectContaining({ start: expect.any(Number) as number })]);
      console.log(
        `${mode}: ${String(rows)} rows by ${target.toISOString()}, at most ${longest.toFixed(1)} s between two`,
      );
      await handOver();
      const restoredName = await restoreToMinute(page, {
        texts: ENGLISH,
        target,
        timeZone: TIME_ZONE,
        place,
        what: mode,
        rows,
        ...(mode === "manual" ? { mainPassword } : {}),
      });
      const restored = await databaseNamed(owner, environmentId, restoredName);
      if (restored === undefined) throw new Error(`${restoredName} is not on Dokploy.`);
      expect(
        await runSql(sqlAt, text(restored, "postgresId"), "SELECT count(*) FROM rows", "count"),
        "the rows of the restored database",
      ).toBe(String(rows));
      await handOver();
      await discardRestored(page, { texts: ENGLISH, restoredName, place, what: mode });

      if (mode !== "manual") {
        // An image that does not exist: Dokploy cannot deploy it, and the agent goes on.
        await restart(`pitrus-agent-missing-${run}:none`);
        await askAgentUpdate(page, agent);
        await untilState(page, UPDATE.interrupted, `${mode}: the update to a missing image`);
        expect(await runningImage(agent), "the image that still runs").toBe(newer);
        await goBack(page);
        await finishProcedure(page, place, `${mode}: the way back from it`, UNTIL_BACK, undefined, { handOver });
        expect(await runningImage(agent), "the image after the way back").toBe(newer);
        const last = await writeRow(sqlAt, postgresId, 3);
        const after = await windowReaches(page, databaseId, last, `${mode}: the row after the way back`);
        expect(
          after.filter((range) => range.end > first.getTime()),
          "the window at the end, in one range",
        ).toHaveLength(1);
      }

      const secrets = [access.member.reveal(), mainPassword, testBucket(access).secretKey.reveal(), "AGE-SECRET-KEY-"];
      const leaks = server.output.filter((line) => secrets.some((secret) => line.includes(secret)));
      expect(leaks.length, "lines of the server's output that show a secret").toBe(0);
      expect(browser.problems, "errors of the page").toEqual([]);
      succeeded = true;
    } finally {
      if (!succeeded && server !== undefined) {
        const said = server.output.filter((line) => /\b(WARN|ERROR)\b/u.test(line)).slice(-40);
        console.log(`${mode}: the server's warnings and errors\n${maskText(said.join("\n"), accessMasks(access))}`);
      }
      const snapshot = before;
      const steps: TeardownStep[] = [
        { what: "the browser", run: async () => browser?.browser.close() },
        { what: "the server of Pitrus", run: async () => server?.stop() },
      ];
      if (snapshot !== undefined) steps.push({ what: "the services of the mode", run: () => putAway(snapshot) });
      await runEveryStep(steps).catch((error: unknown) => {
        if (succeeded) throw error;
        console.log((error as Error).message);
      });
    }
  });
});

/** Deletes the compose services the mode created: new since it started, and named for this step or an owner it wrote. */
async function putAway(before: ReadonlyMap<string, string>): Promise<void> {
  const owners = readOwners(ownersFile(stepWord(prefix)));
  for (const [name, composeId] of await composeNames()) {
    if (!createdByTheTrial(name, before, prefix, owners)) continue;
    console.log(`Deleting ${name}`);
    try {
      await deleteCompose(owner, await composeService(owner, composeId));
    } catch (error) {
      console.log(`${name} could not be deleted: ${(error as Error).message}`);
    }
  }
}
