// `pnpm --filter @pitrus/live journeys`: the user journeys of Pitrus from end to end on the test Dokploy, the trials of
// the release chain before each version (architecture, section 6; S23). A person at the interface
// (Chromium, with a passkey, in a time zone other than UTC), in the sealed mode by default:
// - install: Pitrus installed from the files of its catalog template, as in the trial of S22 (src/installation.ts):
//   imported, refused over HTTP, served over HTTPS, then the first visit with the setup token;
// - settle: the storage, the master key, the access, and an alert channel in JSON at the trial's receiver;
// - protect: the agent of the server installed from the first protection, then one database of each version of
//   PostgreSQL (15 to 19) protected;
// - restore: a row in each, then a second one after the next minute; each database restored to that minute, its
//   rows counted with SQL in the restored database itself, then discarded;
// - copy-back: in each database a row, then past the next minute a table and a second row; a restore to that minute
//   kept, copied back into the original (the check and the warnings show the table removed), the original then holding
//   the rows of the minute without the table; the copy discarded, then a new restore to a later minute (a new timeline);
// - repoint: a restore to a minute kept, the applications pointed at it, the original stopped: the original abandoned,
//   with no replication slot left once started again, then stopped again; the copy, protected as the working
//   database, restored to a minute from its own chain once its first full backup ends. The phases after it play on
//   the working database;
// One switchover at a time, the agent's (the server refuses a second); restores and checks run beside them.
// - come-back: the password and the phone, or the passkey, lost: the person comes back with the rescue file alone
//   (docs/adr/0057), makes a new passkey, gives Dokploy's key again, and restores a database to a minute;
// - alert: an object of the repository deleted, a complete segment an index lists; the monitoring of the deployed
//   server (MonitoringService) posts `repository-damaged` to the receiver by itself, without a relay;
// - deactivate: each database deactivated, its start-up settings removed, as they were before the protection; a
//   repointed one, its working database;
// - large-database, played only when named: the large database of the trials (`shared-large-pg18`, ADR 0030), taken
//   back by the member, protected, then the copy back and the repoint as above, each duration measured; the working
//   database discarded, the large database given back as it was found (its start-up arguments, started, no slot, the
//   trial's tables dropped).
// Each phase plays alone (`PITRUS_LIVE_ONLY`, src/phases.ts): the phases it needs before it (the installation, the
// settings, the protection) are played first as its set-up, not counted, since nothing of a run outlives it. A failed
// run names the phases that failed and the command that replays them. PITRUS_LIVE_MODES tries other access modes
// (`disposable`, `manual`), each with a Pitrus of its own; PITRUS_LIVE_VERSIONS some versions only, such as `15,18`.
// PITRUS_LIVE_SIGN_IN=totp has the person sign in with a password and a TOTP instead of a passkey (src/sign-in.ts).
// PITRUS_LIVE_SERVER puts the databases, their agent and the jobs on a remote server of the test Dokploy; Pitrus and the
// receiver stay on the panel, which the person reaches.
// No secret the trial knows shows in the logs of Pitrus's service, and the page logs no error. Afterwards, the
// services Pitrus created and Pitrus itself are deleted; the global setup deletes what is left, empties the step's
// folder of the bucket and compares the inventories.
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import type { Secret } from "@pitrus/core";
import { DEFAULT_SLOT } from "@pitrus/engine-postgres";
import type { Page } from "@playwright/test";
import { expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess, type TestAccess } from "../src/access.js";
import { bucketStorage, stepBucketPrefix, testBucket } from "../src/bucket.js";
import type { Person } from "../src/browser.js";
import { readBlueprint, TEMPLATE_ID } from "../src/catalog.js";
import { type ComposeService, containerLogs, containers, deleteCompose } from "../src/compose.js";
import { createDatabase } from "../src/databases.js";
import { type Json, record, servicesOf, sleep, testEnvironment, text, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, onRemoteServer, serverImage } from "../src/image.js";
import { installFromTemplate, type TemplateInstallation } from "../src/installation.js";
import {
  comeBack,
  createDisposableKey,
  finishProcedure,
  firstVisit,
  handOverKey,
  isRunning,
  type Mode,
  procedureState,
  setAlertChannel,
  settle,
  T,
} from "../src/interface.js";
import {
  chosenModes,
  chosenVersions,
  completeSegment,
  ENSURED,
  JOURNEY_PHASES,
  type JourneyPhase,
  largeDatabaseArguments,
  needsOf,
  PLAYED_BY_DEFAULT,
} from "../src/journeys.js";
import { ensureLargeDatabase, LARGE_DATABASE_NAME, LARGE_DATABASE_VERSION } from "../src/large-database.js";
import { keepLogs, keptLogsFolder } from "../src/kept-logs.js";
import { accessMasks, type Mask, maskText } from "../src/masking.js";
import { createdByTheTrial, ownersFile, ownersInPath, readOwners, writeOwners } from "../src/owners.js";
import { atMost, Phases } from "../src/phases.js";
import {
  type Access,
  deactivateDatabase,
  installAgent,
  type PlatformDatabase,
  protectDatabase,
} from "../src/protection-gestures.js";
import { Receiver } from "../src/receiver.js";
import {
  databaseNamed,
  discardRestored,
  dokployDatabase,
  ENGLISH,
  minuteAfter,
  protectedDatabaseId,
  restoredOf,
  runSql,
  type SqlPlace,
  startDiscard,
  startRestore,
  waitPast,
  windowHolds,
  windowReaches,
  writeRow,
} from "../src/restore-gestures.js";
import { liveServer } from "../src/server.js";
import { chosenSignIn, PasswordHolder } from "../src/sign-in.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { copyBack, repoint } from "../src/switchover-gestures.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";

/** The address of Dokploy's panel on its network, where Pitrus reaches it (ADR 0028). */
const PANEL = "http://dokploy:3000";

/** The person's time zone, other than UTC: each restore is confirmed in local time and in UTC. */
const TIME_ZONE = "Europe/Paris";

/** Restores at once in one interface: a restore and a discard run beside the other procedures (ADR 0033). */
const RESTORES_AT_ONCE = 2;

/** How long the whole suite may take for one mode: the large database's phase alone takes up to two hours. */
const MODE_TIMEOUT_MS = 4 * 3_600_000;

const prefix = stepPrefix();
const word = stepWord(prefix);

/** A database of the person's, of one version, and what the trial knows of it. */
interface JourneyDatabase extends PlatformDatabase {
  readonly version: number;
  /** Its start-up arguments before the protection: those a deactivation that removes the settings gives back. */
  readonly argumentsBefore: readonly string[];
  readonly mainPassword: string;
  /** Where its SQL runs: on its server's network. */
  readonly sql: SqlPlace;
  /** Its identifier in Pitrus, once protected. */
  id?: string;
  /** The copy a repoint pointed the applications at, protected in its place: the phases after it play on it. */
  working?: { readonly name: string; readonly postgresId: string; readonly id: string };
}

/** The table written after the minute of a copy back, which the copy back removes from the original. */
const SWITCHOVER_TABLE = "later";

/** The start-up arguments of a database on Dokploy. */
async function argumentsOf(owner: LiveClient, postgresId: string): Promise<string[]> {
  const database = await dokployDatabase(owner, postgresId);
  return Array.isArray(database.args) ? database.args.map(String) : [];
}

/** The names of the compose services of the test environment. */
async function composeNames(owner: LiveClient, environmentId: string): Promise<Map<string, string>> {
  const services = await servicesOf(owner, environmentId, "compose");
  return new Map(services.map((service) => [text(service, "name"), text(service, "composeId")]));
}

/** A database's identifier on Dokploy: its working database's, after a repoint. */
function postgresIdOf(database: JourneyDatabase): string {
  return database.working?.postgresId ?? database.postgresId;
}

/** How the report names a database. */
function labelOf(database: JourneyDatabase): string {
  return database.name === LARGE_DATABASE_NAME ? LARGE_DATABASE_NAME : `PostgreSQL ${String(database.version)}`;
}

/** Seconds since an instant, for the report. */
const secondsSince = (start: number): number => Math.round((Date.now() - start) / 1000);

for (const mode of chosenModes()) {
  it(
    `plays the user journeys of Pitrus installed from its template, in ${mode} mode`,
    async (context) => {
      const phases = new Phases<JourneyPhase>("journeys", JOURNEY_PHASES, {
        byDefault: PLAYED_BY_DEFAULT,
        errors: () => context.task.result?.errors?.length ?? 0,
      });
      await playJourneys(mode, phases);
      phases.finish();
    },
    MODE_TIMEOUT_MS,
  );
}

/** One mode: its own Pitrus, its own databases, every phase selected; everything it created put away after. */
async function playJourneys(mode: Mode, phases: Phases<JourneyPhase>): Promise<void> {
  const run = randomBytes(3).toString("hex");
  const access: TestAccess = readTestAccess();
  const owner = ownerClient(access);
  const member = memberClient(access);
  const environmentId = await testEnvironment(member);
  const serverId = await liveServer(owner, member);
  const needed = needsOf(phases.selected);
  const versions = needed.has("protect") ? chosenVersions() : [];
  const report: string[] = [];
  const measured = (line: string): void => {
    report.push(line);
    console.log(line);
  };

  // The agent's image, on the databases' server, and the interface's with it, on the panel, where Pitrus runs.
  const agent = await buildImage(access, member, environmentId, AGENT_IMAGE, process.env.PITRUS_COMMIT);
  if (serverId !== undefined) {
    await buildImage(access, member, environmentId, onRemoteServer(AGENT_IMAGE, serverId), process.env.PITRUS_COMMIT);
  }
  const server = await buildImage(access, member, environmentId, serverImage(agent.image), process.env.PITRUS_COMMIT);
  console.log(
    `Images ${server.image} and ${agent.image}, commit ${server.revision}` +
      (server.uncommittedChanges ? " (uncommitted changes left out)" : "") +
      (serverId === undefined ? "" : ", the databases on the remote server"),
  );

  const pitrusName = `${prefix}${TEMPLATE_ID}-${mode}-${run}`;
  const receiverName = `${prefix}receiver-${mode}`;
  const storagePrefix = `${stepBucketPrefix(word)}${mode}-${run}`;
  const repository = bucketStorage(testBucket(access), `${storagePrefix}/`);
  const place = { owner, environmentId };
  // The SQL of the person's databases runs on their server; the large database's on the panel, where it is. Its jobs
  // are the owner's: the member is Pitrus's account, and Pitrus, deployed on the server, creates its own services with
  // it outside the creation lock of the tools. Dokploy writes the member's whole list of services back at each
  // creation, so two at once leave the member without one of them (ADR 0014): the owner's creations do not touch it.
  const panelSql: SqlPlace = {
    owner,
    member: owner,
    environmentId,
    jobPrefix: `${prefix}sql-${mode}-${run}`,
    description: "Pitrus S23 journeys: runs SQL in a test database, deleted after",
  };
  const sqlPlace: SqlPlace = serverId === undefined ? panelSql : { ...panelSql, serverId };
  const alertToken = randomBytes(16).toString("hex");
  const databases: JourneyDatabase[] = [];
  const made: TemplateInstallation = {};
  let before: ReadonlyMap<string, string> | undefined;
  let receiver: Receiver | undefined;
  let disposable: { readonly id: string; readonly key: Secret } | undefined;
  // Changed by the phases, read by the putting away: an object, which the type checker does not narrow.
  const state: { large?: JourneyDatabase; largeProtected: boolean; agentInstalled: boolean } = {
    largeProtected: false,
    agentInstalled: false,
  };
  let succeeded = false;
  // How the person signs in, and what the way back needs: the rescue file they kept.
  const signIn = chosenSignIn();
  const holder = signIn === "totp" ? new PasswordHolder() : undefined;
  let rescueFile: Secret | undefined;

  /** Plays a phase if selected, else as the set-up of a later one if it needs it; the run stops if it failed. */
  const stage = async (phase: JourneyPhase, body: () => Promise<void>): Promise<void> => {
    if (phases.has(phase)) {
      const played = { done: false };
      await phases.run(phase, async () => {
        await body();
        played.done = true;
      });
      if (!played.done && ENSURED.includes(phase))
        throw new Error(`The phase ${phase} failed: the phases after it need it.`);
      return;
    }
    if (!needed.has(phase)) return;
    console.log(`Set-up ${phase}: started (a phase played alone needs it)`);
    const started = Date.now();
    await body();
    console.log(`Set-up ${phase}: done in ${String(secondsSince(started))} s`);
  };

  try {
    before = await composeNames(owner, environmentId);
    // The person's databases, one per version, given to the member: created and started at once.
    const created = await Promise.all(
      versions.map(async (version) => {
        const name = `${prefix}${mode}-${String(version)}`;
        const postgresId = await createDatabase(owner, member, {
          environmentId,
          name,
          version,
          ...(serverId === undefined ? {} : { serverId }),
        });
        await waitFor(
          `${name} to run`,
          async () => ((await dokployDatabase(owner, postgresId)).applicationStatus === "done" ? true : undefined),
          { timeoutMs: 600_000 },
        );
        const database = await dokployDatabase(owner, postgresId);
        return {
          name,
          postgresId,
          version,
          argumentsBefore: Array.isArray(database.args) ? database.args.map(String) : [],
          mainPassword: text(database, "databasePassword"),
          // A job prefix of its own: the jobs of several databases run at once.
          sql: { ...sqlPlace, jobPrefix: `${sqlPlace.jobPrefix}-${String(version)}` },
        };
      }),
    );
    databases.push(...created);
    // The receiver of the alert channel, on the panel's network, where Pitrus posts.
    receiver = await Receiver.deploy(member, environmentId, agent.image, receiverName);
    if (mode === "disposable") disposable = await createDisposableKey(member, `${prefix}disposable-${run}`);
    const journeyAccess: Access = {
      mode,
      test: access,
      place,
      ...(disposable === undefined ? {} : { disposable: disposable.key }),
    };

    let page: Page | undefined;
    const thePage = (): Page => {
      if (page === undefined) throw new Error("Pitrus is not installed.");
      return page;
    };

    await stage("install", async () => {
      const started = Date.now();
      const installed = await installFromTemplate(
        owner,
        {
          environmentId,
          name: pitrusName,
          description: "Pitrus S23 journeys: Pitrus installed from its catalog template, deleted after",
        },
        readBlueprint(),
        server.image,
        made,
        {
          // The owners Pitrus names its services after are written down before it creates any (src/owners.ts).
          beforeApi: (path) => {
            writeOwners(ownersFile(word), ownersInPath(path));
          },
          timezoneId: TIME_ZONE,
        },
      );
      expect.soft(installed.unexpectedProblems, "errors of the page before Pitrus starts over HTTPS").toEqual([]);
      page = installed.person.page;
      await firstVisit(page, installed.setupToken, holder);
      measured(`Installation from the template, signed in by ${signIn}: ${String(secondsSince(started))} s`);
    });

    await stage("settle", async () => {
      const bucket = { ...testBucket(access), prefix: storagePrefix };
      rescueFile = await settle(thePage(), mode, bucket, PANEL, access.member);
      if (receiver === undefined) throw new Error("The receiver is not deployed.");
      await setAlertChannel(thePage(), receiver.url("alert", alertToken));
    });

    await stage("protect", async () => {
      const first = databases[0];
      if (first === undefined) throw new Error("No database to protect.");
      let started = Date.now();
      await installAgent(thePage(), journeyAccess, first);
      state.agentInstalled = true;
      measured(`Agent installed: ${String(secondsSince(started))} s`);
      for (const database of databases) {
        started = Date.now();
        await protectDatabase(thePage(), journeyAccess, database, { mainPassword: database.mainPassword });
        database.id = await protectedDatabaseId(thePage(), database.name);
        expect
          .soft(
            (await argumentsOf(owner, database.postgresId)).length,
            `the start-up arguments the protection added to PostgreSQL ${String(database.version)}`,
          )
          .toBeGreaterThan(database.argumentsBefore.length);
        measured(`PostgreSQL ${String(database.version)} protected: ${String(secondsSince(started))} s`);
      }
    });

    /**
     * Writes a row in each database, then a second one after the next minute, and gives the minute after the first:
     * a restore to it holds the first row and not the second. Waits until each window reaches it.
     */
    const rowsAroundAMinute = async (chosen: readonly JourneyDatabase[], batch: number): Promise<Map<string, Date>> => {
      for (const database of chosen) {
        await windowReaches(
          thePage(),
          idOf(database),
          new Date(0),
          `PostgreSQL ${String(database.version)}: the first full backup`,
        );
      }
      const targets = new Map<string, Date>();
      await Promise.all(
        chosen.map(async (database) => {
          targets.set(database.name, minuteAfter(await writeRow(database.sql, postgresIdOf(database), batch)));
        }),
      );
      await waitPast(new Date(Math.max(...[...targets.values()].map((target) => target.getTime()))));
      await Promise.all(chosen.map((database) => writeRow(database.sql, postgresIdOf(database), batch + 1)));
      for (const database of chosen) {
        const target = targets.get(database.name);
        if (target === undefined) continue;
        await windowReaches(
          thePage(),
          idOf(database),
          target,
          `PostgreSQL ${String(database.version)}: the log of the row`,
        );
      }
      return targets;
    };

    /**
     * The person's screen: the one page whose virtual authenticator holds the passkey, which every gesture that unlocks
     * the keys needs (a restore, a discard, a switchover and its confirmation). An authenticator belongs to one page,
     * and Chromium's copy of a passkey has no PRF: the gestures take the screen one at a time, while other pages
     * follow the procedures as they run.
     */
    const atTheScreen = atMost(1);

    /** Hands the platform key over at the screen, in the modes with a key. */
    const screenHandOver = (): Promise<void> => handOverKey(thePage(), mode, disposable?.key);

    /** Makes a gesture at the screen, the key handed over first, and the person's part of the procedure it starts. */
    const atScreen = (what: string, gesture: (screen: Page) => Promise<void>): Promise<string> =>
      atTheScreen(async () => {
        const screen = thePage();
        await handOverKey(screen, mode, disposable?.key);
        await gesture(screen);
        await finishProcedure(screen, place, what, T, undefined, { untilRunning: true, handOver: screenHandOver });
        return new URL(screen.url()).pathname;
      });

    /**
     * Follows a procedure from a page of its own while it runs by itself; when it waits for the person, the screen does
     * the person's part. Returns once it is finished.
     */
    const follow = async (watcher: Page, path: string, what: string): Promise<void> => {
      const procedure = path.split("/").at(-1) ?? "";
      const deadline = Date.now() + 1_800_000;
      for (;;) {
        const shown = await procedureState(watcher, procedure);
        if (shown === "finished") return;
        if (shown === "cleaned-up") throw new Error(`${what} was cleaned up.`);
        if (Date.now() > deadline) throw new Error(`${what} did not finish within 30 minutes (${String(shown)}).`);
        if (isRunning(shown)) {
          await sleep(5000);
          continue;
        }
        await atTheScreen(async () => {
          await thePage().goto(path);
          await finishProcedure(thePage(), place, what, T, undefined, { untilRunning: true, handOver: screenHandOver });
        });
      }
    };

    /** Discards a restored database, following the discard from a page of its own. */
    const discard = async (watcher: Page, restoredName: string, what: string): Promise<void> => {
      const started = Date.now();
      const path = await atScreen(`${what}: the discard`, (screen) => startDiscard(screen, ENGLISH, restoredName));
      await follow(watcher, path, `${what}: the discard`);
      expect
        .soft(
          await databaseNamed(owner, environmentId, restoredName),
          `${what}: the restored database after its discard`,
        )
        .toBeUndefined();
      measured(`${what}: the restored database discarded in ${String(secondsSince(started))} s`);
    };

    /**
     * Restores a database to a minute, followed from a page of its own, counts its rows with SQL in the restored
     * database, and discards it unless asked to keep it; gives the restored database's name.
     */
    const restoreAndCount = async (
      database: JourneyDatabase,
      target: Date,
      rows: number,
      options: { readonly keep?: boolean; readonly what?: string } = {},
    ): Promise<string> => {
      const what = options.what ?? labelOf(database);
      const own = await thePage().context().newPage();
      try {
        const started = Date.now();
        const path = await atScreen(`${what}: the restore`, (screen) =>
          startRestore(screen, {
            texts: ENGLISH,
            target,
            timeZone: TIME_ZONE,
            place,
            what,
            rows,
            databaseId: idOf(database),
            ...(mode === "manual" ? { mainPassword: database.mainPassword } : {}),
          }),
        );
        await follow(own, path, `${what}: the restore`);
        await own.goto(path);
        const restoredName = await restoredOf(own, ENGLISH, rows);
        const restoreSeconds = secondsSince(started);
        const restored = await databaseNamed(owner, environmentId, restoredName);
        if (restored === undefined) throw new Error(`${what}: ${restoredName} is not on Dokploy.`);
        const counted = await runSql(
          database.sql,
          text(restored, "postgresId"),
          "SELECT count(*) FROM rows",
          `count-${database.name}`,
        );
        expect.soft(counted, `${what}: the rows of the restored database`).toBe(String(rows));
        measured(`${what} restored to ${target.toISOString()}: ${String(restoreSeconds)} s, ${counted} row(s)`);
        if (options.keep !== true) await discard(own, restoredName, what);
        return restoredName;
      } finally {
        await own.close();
      }
    };

    await stage("restore", async () => {
      const targets = await rowsAroundAMinute(databases, 1);
      const limited = atMost(RESTORES_AT_ONCE);
      const started = Date.now();
      const results = await Promise.allSettled(
        databases.map((database) =>
          limited(async () => {
            const target = targets.get(database.name);
            if (target === undefined) throw new Error(`No minute for ${database.name}.`);
            await restoreAndCount(database, target, 1);
          }),
        ),
      );
      measured(
        `Restores of ${String(databases.length)} database(s), ${String(RESTORES_AT_ONCE)} at once: ` +
          `${String(secondsSince(started))} s`,
      );
      const failed = results.flatMap((result) => (result.status === "rejected" ? [result.reason as Error] : []));
      if (failed.length > 0) throw new Error(failed.map((error) => error.message).join("\n"));
    });

    /**
     * Restores at once; a switchover holds the screen until it finishes, which also keeps to the one the agent takes at
     * a time (ADR 0033, 0037).
     */
    const restoreSlots = atMost(RESTORES_AT_ONCE);

    /** The rows of the table `rows` in a database's working database, as its own SQL counts them. */
    const countRows = async (database: JourneyDatabase): Promise<number> =>
      Number(await runSql(database.sql, postgresIdOf(database), "SELECT count(*) FROM rows", `count-${database.name}`));

    /**
     * Writes a row, then past the next minute another, after a statement if any; gives that minute and the rows a
     * restore to it holds, once the restore window reaches it.
     */
    const aMinuteToRestore = async (
      page: Page,
      database: JourneyDatabase,
      batch: number,
      before = "",
    ): Promise<{ readonly target: Date; readonly rows: number }> => {
      for (let attempt = 1; ; attempt += 1) {
        const target = minuteAfter(await writeRow(database.sql, postgresIdOf(database), batch));
        const rows = await countRows(database);
        await waitPast(target);
        // The statement runs once: a minute in a gap is tried again with rows alone.
        await writeRow(database.sql, postgresIdOf(database), batch + 1, attempt === 1 ? before : "");
        const ranges = await windowReaches(page, idOf(database), target, `${labelOf(database)}: the log of the row`);
        if (windowHolds(ranges, target)) return { target, rows };
        // After a copy back the window starts again at the end of the next full backup: a minute before it is in a
        // gap, and stays there. A later one is chosen once that backup ended.
        if (attempt === 3)
          throw new Error(`${labelOf(database)}: ${target.toISOString()} stays in a gap of the window.`);
        console.log(`${labelOf(database)}: ${target.toISOString()} is in a gap of the window, a later minute chosen`);
      }
    };

    /** Plays a flow on each database in a page of its own, at once; fails naming each that failed. */
    const onEach = async (
      chosen: readonly JourneyDatabase[],
      flow: (page: Page, database: JourneyDatabase) => Promise<void>,
    ): Promise<void> => {
      const results = await Promise.allSettled(
        chosen.map(async (database) => {
          const own = await thePage().context().newPage();
          try {
            await flow(own, database);
          } finally {
            await own.close();
          }
        }),
      );
      const failed = results.flatMap((result) => (result.status === "rejected" ? [result.reason as Error] : []));
      if (failed.length > 0) throw new Error(failed.map((error) => error.message).join("\n"));
    };

    /**
     * The copy back of a restore to a minute: the check and the warnings show the table written after it removed, the
     * original then holds the rows of the minute without it; the copy discarded, then a restore to a later minute.
     */
    const copyBackFlow = async (page: Page, database: JourneyDatabase): Promise<void> => {
      const what = labelOf(database);
      const before = await aMinuteToRestore(
        page,
        database,
        11,
        `CREATE TABLE IF NOT EXISTS ${SWITCHOVER_TABLE} (id int); `,
      );
      const copy = await restoreSlots(() =>
        restoreAndCount(database, before.target, before.rows, { keep: true, what: `${what}, before the copy back` }),
      );
      await atTheScreen(async () => {
        const started = Date.now();
        await copyBack(thePage(), {
          place,
          restoredName: copy,
          originalName: database.name,
          what,
          handOver: screenHandOver,
          removed: SWITCHOVER_TABLE,
        });
        measured(`${what}: the copy back checked and run in ${String(secondsSince(started))} s`);
      });
      expect.soft(await countRows(database), `${what}: the rows of the original after the copy back`).toBe(before.rows);
      expect
        .soft(
          await runSql(
            database.sql,
            postgresIdOf(database),
            `SELECT to_regclass('${SWITCHOVER_TABLE}') IS NULL`,
            `table-gone-${database.name}`,
          ),
          `${what}: the table the copy back removes`,
        )
        .toBe("t");
      await restoreSlots(() => discard(page, copy, `${what}, the copy copied back`));
      const after = await aMinuteToRestore(page, database, 13);
      await restoreSlots(() =>
        restoreAndCount(database, after.target, after.rows, { what: `${what}, after the copy back` }),
      );
    };

    /**
     * The repoint to a restore to a minute, the original stopped: abandoned, without a slot once started again, then
     * stopped again; the copy, the working database, restored to a minute from its own chain.
     */
    const repointFlow = async (page: Page, database: JourneyDatabase): Promise<void> => {
      const what = labelOf(database);
      const before = await aMinuteToRestore(page, database, 21);
      const copy = await restoreSlots(() =>
        restoreAndCount(database, before.target, before.rows, { keep: true, what: `${what}, before the repoint` }),
      );
      await atTheScreen(async () => {
        const started = Date.now();
        await repoint(thePage(), {
          place,
          restoredName: copy,
          originalName: database.name,
          what,
          handOver: screenHandOver,
        });
        measured(`${what}: the repoint in ${String(secondsSince(started))} s`);
      });
      const original = database.postgresId;
      expect
        .soft((await dokployDatabase(owner, original)).applicationStatus, `${what}: the original after the repoint`)
        .not.toBe("done");
      // The original, started again by the trial, kept its data and has no replication slot left.
      await owner.post("postgres.deploy", { postgresId: original }, 900_000);
      await waitFor(
        `${database.name} to run again`,
        async () => ((await dokployDatabase(owner, original)).applicationStatus === "done" ? true : undefined),
        { timeoutMs: 900_000, everyMs: 5_000 },
      );
      expect
        .soft(
          await runSql(database.sql, original, "SELECT count(*) FROM pg_replication_slots", `slots-${database.name}`),
          `${what}: the replication slots of the original after the repoint`,
        )
        .toBe("0");
      expect
        .soft(
          Number(await runSql(database.sql, original, "SELECT count(*) FROM rows", `kept-${database.name}`)),
          `${what}: the original's rows, the one after the minute among them`,
        )
        .toBe(before.rows + 1);
      await owner.post("postgres.stop", { postgresId: original }, 900_000);
      // The copy, the working database: restored to a minute from its own chain, once its first full backup ends.
      const copied = await databaseNamed(owner, environmentId, copy);
      if (copied === undefined) throw new Error(`${what}: ${copy} is not on Dokploy.`);
      database.working = {
        name: copy,
        postgresId: text(copied, "postgresId"),
        id: await protectedDatabaseId(page, copy),
      };
      const started = Date.now();
      await windowReaches(page, idOf(database), new Date(0), `${what}: the working database's first full backup`);
      measured(`${what}: the working database's first full backup, ${String(secondsSince(started))} s after`);
      const after = await aMinuteToRestore(page, database, 23);
      await restoreSlots(() =>
        restoreAndCount(database, after.target, after.rows, { what: `${what}, the working database` }),
      );
    };

    await stage("copy-back", () => onEach(databases, copyBackFlow));
    await stage("repoint", () => onEach(databases, repointFlow));

    // Everything lost but the rescue file: the backups open again to the person, as a restore shows, and so do the keys
    // of the agents, which the deactivations that follow need.
    await stage("come-back", async () => {
      const [database] = databases;
      if (rescueFile === undefined || made.person === undefined || database === undefined) {
        throw new Error("No rescue file, no person or no database to come back to.");
      }
      const started = Date.now();
      holder?.lose();
      await made.person.losePasskeys();
      await comeBack(thePage(), mode, rescueFile, access.member);
      measured(`Back with the rescue file: ${String(secondsSince(started))} s`);
      const { target, rows } = await aMinuteToRestore(thePage(), database, 31);
      await restoreAndCount(database, target, rows, { what: `${labelOf(database)}, once back` });
    });

    await stage("alert", async () => {
      if (receiver === undefined) throw new Error("The receiver is not deployed.");
      const alerts = async (): Promise<{ kind: string; time: Date }[]> =>
        ((await receiver?.received()) ?? [])
          .filter((item) => item.channel === "alert")
          .flatMap((item) => {
            const body = item.body as { kind?: unknown } | undefined;
            return typeof body?.kind === "string" ? [{ kind: body.kind, time: new Date(item.time) }] : [];
          });
      // Nothing before: the journeys so far raised no failure.
      expect
        .soft(
          (await alerts()).map((alert) => alert.kind),
          "alerts received before the alert phase",
        )
        .toEqual([]);
      const database = databases[0];
      if (database === undefined) throw new Error("No protected database.");
      let deleted = await completeSegment(repository, idOf(database));
      if (deleted === undefined) {
        // Played alone, right after the set-up: a segment completed, then listed by the next part of its index.
        await writeRow(database.sql, postgresIdOf(database), 9);
        await runSql(database.sql, postgresIdOf(database), "SELECT pg_switch_wal()", "switch");
        deleted = await waitFor("a complete segment", () => completeSegment(repository, idOf(database)), {
          timeoutMs: 300_000,
          everyMs: 10_000,
        });
        await sleep(90_000);
      }
      const damaged = new Date();
      await repository.delete(deleted);
      console.log(`A complete segment of PostgreSQL ${String(database.version)} deleted from the repository`);
      await waitFor(
        "the alert of a damaged repository, from the interface",
        async () =>
          (await alerts()).some((alert) => alert.kind === "repository-damaged" && alert.time >= damaged)
            ? true
            : undefined,
        { timeoutMs: 300_000, everyMs: 15_000 },
      );
      measured(`Alert repository-damaged received ${String(secondsSince(damaged.getTime()))} s after the damage`);
    });

    await stage("large-database", async () => {
      // Taken back by the member, as `copy-back` does; given back as it was found.
      const postgresId = await ensureLargeDatabase(owner, member, environmentId);
      const found = await dokployDatabase(owner, postgresId);
      const largeDatabase: JourneyDatabase = {
        name: LARGE_DATABASE_NAME,
        postgresId,
        version: LARGE_DATABASE_VERSION,
        argumentsBefore: largeDatabaseArguments(found),
        mainPassword: text(found, "databasePassword"),
        sql: { ...panelSql, jobPrefix: `${panelSql.jobPrefix}-large` },
      };
      state.large = largeDatabase;
      let started = Date.now();
      if (!state.agentInstalled) {
        await installAgent(thePage(), journeyAccess, largeDatabase);
        state.agentInstalled = true;
        measured(`Agent installed: ${String(secondsSince(started))} s`);
        started = Date.now();
      }
      await protectDatabase(thePage(), journeyAccess, largeDatabase, { mainPassword: largeDatabase.mainPassword });
      state.largeProtected = true;
      largeDatabase.id = await protectedDatabaseId(thePage(), largeDatabase.name);
      await windowReaches(thePage(), largeDatabase.id, new Date(0), `${LARGE_DATABASE_NAME}: the first full backup`);
      measured(`${LARGE_DATABASE_NAME}: protection and first full backup, ${String(secondsSince(started))} s`);
      // The two switchovers, each restore and each switchover measured.
      await onEach([largeDatabase], copyBackFlow);
      await onEach([largeDatabase], repointFlow);
      // The working database discarded, the agent letting it go first; the large database given back as it was found:
      // its start-up arguments as before, started again, no slot left, the trial's tables dropped.
      const working = largeDatabase.working;
      if (working !== undefined) {
        started = Date.now();
        await screenHandOver();
        await discardRestored(thePage(), {
          texts: ENGLISH,
          restoredName: working.name,
          place,
          what: `${LARGE_DATABASE_NAME}, the working database`,
        });
        measured(`${LARGE_DATABASE_NAME}: the working database discarded in ${String(secondsSince(started))} s`);
      }
      started = Date.now();
      await giveBackLargeDatabase(owner, largeDatabase);
      state.largeProtected = false;
      measured(`${LARGE_DATABASE_NAME}: given back in ${String(secondsSince(started))} s`);
      expect
        .soft(await argumentsOf(owner, postgresId), `${LARGE_DATABASE_NAME}: its start-up arguments given back`)
        .toEqual(largeDatabase.argumentsBefore);
    });

    await stage("deactivate", async () => {
      // Each database tried, even after one failed: the report tells one that stays from all of them.
      const failures: string[] = [];
      for (const database of databases) {
        const started = Date.now();
        const name = database.working?.name ?? database.name;
        try {
          await deactivateDatabase(thePage(), journeyAccess, name, { removeSettings: true });
        } catch (error) {
          failures.push((error as Error).message);
          continue;
        }
        const given = await argumentsOf(owner, postgresIdOf(database));
        if (database.working === undefined) {
          expect
            .soft(given, `the start-up arguments of ${labelOf(database)} after the deactivation`)
            .toEqual(database.argumentsBefore);
        } else {
          // The working database's arguments before its protection are those the repoint gave it: none to compare.
          console.log(`${labelOf(database)}: the working database deactivated, ${String(given.length)} argument(s)`);
        }
        expect
          .soft(
            (await dokployDatabase(owner, postgresIdOf(database))).applicationStatus,
            `${labelOf(database)} after the deactivation`,
          )
          .toBe("done");
        measured(`${labelOf(database)} deactivated: ${String(secondsSince(started))} s`);
      }
      if (failures.length > 0) throw new Error(failures.join("\n"));
    });

    // No secret the trial knows in the logs of Pitrus's service; no error in the page.
    if (made.pitrus !== undefined && made.person !== undefined) {
      const secrets = [
        access.member.reveal(),
        testBucket(access).secretKey.reveal(),
        alertToken,
        "AGE-SECRET-KEY-",
        ...databases.map((database) => database.mainPassword),
        ...(state.large === undefined ? [] : [state.large.mainPassword]),
        ...(disposable === undefined ? [] : [disposable.key.reveal()]),
        ...(holder?.secrets() ?? []),
      ];
      expect
        .soft(
          made.person.sent.filter(({ body }) => (holder?.secrets() ?? []).some((secret) => body.includes(secret)))
            .length,
          "requests that carry the password, or the key of its TOTP",
        )
        .toBe(0);
      const container = (await containers(owner, made.pitrus)).get(TEMPLATE_ID);
      if (container === undefined) throw new Error("The container of Pitrus is not found.");
      const logs = await containerLogs(owner, made.pitrus, container, 10_000);
      expect
        .soft(
          logs.filter((line) => secrets.some((secret) => line.includes(secret))).length,
          "lines of Pitrus's logs that show a secret",
        )
        .toBe(0);
      expect.soft(made.person.problems, "errors of the page").toEqual([]);
    }
    succeeded = true;
  } finally {
    if ((!succeeded || phases.failed) && made.pitrus !== undefined) {
      // What Pitrus said of the failure, its warnings and errors, the test access and the mode's secrets masked.
      const masks = [
        ...accessMasks(access),
        ...(disposable === undefined ? [] : [{ value: disposable.key.reveal(), label: "[disposable-key]" }]),
      ];
      const container = (await containers(owner, made.pitrus).catch(() => new Map<string, Json>())).get(TEMPLATE_ID);
      if (container !== undefined) {
        const said = (await containerLogs(owner, made.pitrus, container, 2000).catch(() => [] as string[]))
          .filter((line) => /\b(WARN|ERROR)\b/u.test(line))
          .slice(-40);
        console.log(`${mode}: Pitrus's warnings and errors\n${maskText(said.join("\n"), masks)}`);
      }
    }
    /** Every value of the test access and every secret of the run, masked in what the run keeps. */
    const secretMasks = (): Mask[] => [
      ...accessMasks(access),
      { value: alertToken, label: "[alert-token]" },
      ...(holder?.secrets() ?? []).map((value) => ({ value, label: "[sign-in]" })),
      ...databases.map((database) => ({ value: database.mainPassword, label: "[main-password]" })),
      ...(state.large === undefined ? [] : [{ value: state.large.mainPassword, label: "[main-password]" }]),
      ...(disposable === undefined ? [] : [{ value: disposable.key.reveal(), label: "[disposable-key]" }]),
    ];
    const steps: TeardownStep[] = [];
    const kept = made.pitrus;
    if (kept !== undefined) {
      // What Pitrus said, kept before its service is deleted: its logs, and its audit log while the browser is open.
      steps.push({
        what: "Pitrus's logs and audit log, kept",
        run: () => keepPitrusLogs(owner, kept, made.person, `${prefix}${mode}-${run}`, secretMasks()),
      });
    }
    steps.push({ what: "the browser", run: async () => made.person?.browser.close() });
    const snapshot = before;
    if (snapshot !== undefined) {
      steps.push({
        what: "the services Pitrus created",
        run: () =>
          putAwayCreated(owner, environmentId, snapshot, [pitrusName, receiverName], (texts) => {
            const files = keepLogs(join(keptLogsFolder(`${prefix}${mode}-${run}`), "jobs"), texts, secretMasks());
            if (files.length > 0) console.log(`Logs of the services Pitrus left kept in ${files.join(", ")}`);
          }),
      });
    }
    const largeLeft = state.large;
    if (largeLeft !== undefined && state.largeProtected) {
      // The large database stays: what the protection added to it is taken away, even after a failure, once its
      // agent is gone.
      steps.push({
        what: `${LARGE_DATABASE_NAME}, given back`,
        run: () => giveBackLargeDatabase(owner, largeLeft),
      });
    }
    const pitrus = made.pitrus;
    if (pitrus !== undefined) steps.push({ what: "Pitrus", run: () => deleteCompose(owner, pitrus) });
    const deployed = receiver;
    if (deployed !== undefined) steps.push({ what: "the receiver", run: () => deployed.delete() });
    const key = disposable;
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
    console.log(
      `\n${mode}: what the journeys measured\n${[...report, ...phases.summary()].map((line) => `  ${line}`).join("\n")}`,
    );
  }

  /** A protected database's identifier in Pitrus: its working database's, after a repoint. */
  function idOf(database: JourneyDatabase): string {
    if (database.working !== undefined) return database.working.id;
    if (database.id === undefined) throw new Error(`${database.name} is not protected.`);
    return database.id;
  }
}

/**
 * Keeps the logs of Pitrus's service and its audit log in the tools' folder (src/kept-logs.ts), masked, and says
 * where. The audit log is read through the person's page, page after page, while the browser is open.
 */
async function keepPitrusLogs(
  owner: LiveClient,
  pitrus: ComposeService,
  person: Person | undefined,
  run: string,
  masks: readonly Mask[],
): Promise<void> {
  const container = (await containers(owner, pitrus)).get(TEMPLATE_ID);
  const logs = container === undefined ? [] : await containerLogs(owner, pitrus, container, 10_000);
  const audit =
    person === undefined
      ? []
      : await person.page.evaluate(async () => {
          const entries: unknown[] = [];
          let next: number | null | undefined;
          for (let page = 0; page < 50 && next !== null; page += 1) {
            const path = next === undefined ? "/api/audit-log" : `/api/audit-log?before=${String(next)}`;
            const response = await fetch(path, { headers: { accept: "application/json" } });
            if (!response.ok) break;
            const body = (await response.json()) as { entries: unknown[]; next: number | null };
            entries.push(...body.entries);
            next = body.next;
          }
          return entries;
        });
  const files = keepLogs(
    keptLogsFolder(run),
    { "pitrus.log": `${logs.join("\n")}\n`, "audit.json": `${JSON.stringify(audit, null, 2)}\n` },
    masks,
  );
  console.log(`Pitrus's logs and audit log kept in ${files.join(", ")}`);
}

/**
 * Deletes the compose services Pitrus created: new since the mode started, named for an owner the trial wrote down;
 * those `kept`, Pitrus and the receiver, are deleted after them. The logs of each one's containers go to `keep` first:
 * a job of a procedure that stopped on an error says why only there.
 */
async function putAwayCreated(
  owner: LiveClient,
  environmentId: string,
  before: ReadonlyMap<string, string>,
  kept: readonly string[],
  keep: (texts: Record<string, string>) => void,
): Promise<void> {
  const owners = readOwners(ownersFile(word));
  for (const [name, composeId] of await composeNames(owner, environmentId)) {
    if (kept.includes(name) || !createdByTheTrial(name, before, prefix, owners)) continue;
    console.log(`Deleting ${name}`);
    try {
      const compose = record(await owner.get("compose.one", { composeId }), "compose service");
      const serverId = typeof compose.serverId === "string" ? compose.serverId : undefined;
      const service: ComposeService = {
        composeId,
        appName: text(compose, "appName"),
        ...(serverId === undefined ? {} : { serverId }),
      };
      const texts: Record<string, string> = {};
      for (const [container, found] of await containers(owner, service).catch(() => new Map<string, Json>())) {
        const lines = await containerLogs(owner, service, found).catch((error: unknown) => [
          `The logs were not read: ${(error as Error).message}`,
        ]);
        texts[`${name}-${container}.log`] = `${lines.join("\n")}\n`;
      }
      keep(texts);
      await deleteCompose(owner, service);
    } catch (error) {
      console.log(`${name} could not be deleted: ${(error as Error).message}`);
    }
  }
}

/**
 * Gives the large database back as the run found it, at the end of its phase or after a failure: its start-up
 * arguments as before, the database started again, a replication slot no agent holds and the tables the trial made
 * dropped.
 */
async function giveBackLargeDatabase(owner: LiveClient, database: JourneyDatabase): Promise<void> {
  await owner.post("postgres.update", { postgresId: database.postgresId, args: [...database.argumentsBefore] });
  await owner.post("postgres.deploy", { postgresId: database.postgresId }, 900_000);
  await waitFor(
    `${database.name} to run again`,
    async () => ((await dokployDatabase(owner, database.postgresId)).applicationStatus === "done" ? true : undefined),
    { timeoutMs: 900_000, everyMs: 5_000 },
  );
  await runSql(
    database.sql,
    database.postgresId,
    "SELECT count(pg_drop_replication_slot(slot_name)) FROM pg_replication_slots " +
      `WHERE slot_name = '${DEFAULT_SLOT}' AND NOT active; DROP TABLE IF EXISTS rows, ${SWITCHOVER_TABLE}`,
    "give-back",
  );
}
