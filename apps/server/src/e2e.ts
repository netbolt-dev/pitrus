// A development entry, for the end-to-end tests of the interface only (apps/web/e2e), never the command of an image:
// the server of main.ts, with the core's fake platform and engine and a bucket in memory in place of the adapters,
// and a fake agent. Every half second, the fake agent writes the signed state of each agent the fake platform runs,
// from the settings it runs with, as the real one would: its signing key, and its databases, released once abandoned.
// The platform key is PITRUS_E2E_PLATFORM_KEY. In manual mode, an agent described to the person is taken as deployed
// by them: the fake agent writes its state too. A restore's download task writes its files, and its summary task
// prints two tables. The check of a copy back finds what the copy back would remove (docs/adr/0037).
//
// What a setting is tried with before it is saved (docs/adr/0057) is answered here too: every storage works, but a
// bucket named `refused-bucket`, which it does not have; the platform takes its key and no other; and a message is sent
// to any address, but one that holds `refused`.
//
// It plays one of five scenes, chosen by PITRUS_E2E_SCENE:
// - The end-to-end tests' (the default). Two databases stand on the platform, `orders` and `billing`, and `archive` on
//   another server; `orders` sets in its files a setting that runs a command. Once a database is tracked, the fake
//   agent writes two chains of it, sealed to the master public key of its settings: a full backup an hour ago and a log
//   segment a minute for twenty minutes; then, after ten minutes of lost log, a full backup and a segment a minute up
//   to now. The restore screen shows a window with a gap (docs/adr/0033). The index names a database by its
//   identifier.
// - Two databases of the same name (`same-names`, apps/web/e2e/places.spec.ts): the end-to-end tests' scene, with two
//   databases both named `database` alone on the platform, in the projects `Shop` and `Blog` (docs/adr/0055).
// - A server that reaches nothing (`trials-only`, apps/web/e2e/interface.spec.ts and others): the adapters of a
//   deployed server, whose addresses do not exist in these tests, but for the trials, answered as above, which the
//   first visit needs to go on.
// - A newer version of Pitrus (`updates`, apps/web/e2e/update.spec.ts): the end-to-end tests' scene, with version 1.3.0
//   to install (docs/adr/0058). Asked a first time, the platform does not see the service of Pitrus; a second time, the
//   deployment fails; then the server stops for a moment, and starts again in that version, on the same tool data. An
//   agent installed before then runs an earlier version than the one Pitrus installs (docs/adr/0059): asked a first
//   time, its new version never writes a state, until the agent went back to the former one; a second time, it does.
// - The screenshots of the public site (`screenshots`, apps/web/e2e/screenshots.spec.ts): the product in a healthy
//   state. Three databases of PostgreSQL 17, `shop`, `crm` and `analytics`, stand in one place of the platform's own
//   server, none with a setting that runs a command. Once a database is tracked, the fake agent writes a chain a night for the last
//   four nights, each with its full backup at 02:00 local time and a log segment an hour up to the next one, the last
//   up to now: a window of several days with no gap. The index names a database as the platform does, the agent's
//   state tells a small upload lag and the log the database retains, and the bucket is inspected as protected, its
//   lifecycle rules those Pitrus guides to. A restore's download job is held for a while, so that its procedure is
//   seen in progress. The check of a copy back finds every database of the instance, `postgres` among them; the first
//   finds the shop's applications connected to the original, and the later ones none, as once the person stopped them.

import { Logger } from "@nestjs/common";
import {
  ageStreamEncryption,
  agentId,
  backupKey,
  basisKey,
  type ChainId,
  chainId,
  ChainIndexWriter,
  COPY_BACK_CHECK_TASK,
  databaseRef,
  DEFAULT_BACKUP_SCHEDULE,
  databaseId,
  type DatabaseState,
  digestOf,
  type IndexEntry,
  type JobTask,
  lifecycleGuide,
  lineage,
  logPosition,
  parsePublicKey,
  RESTORE_FETCH_COMMAND,
  Secret,
  sealChainKey,
  sealedKeyKey,
  segmentKey,
  serverRef,
  SigningKey,
  stateKey,
  type TaskVariable,
  timeRange,
  writeAgentState,
} from "@pitrus/core";
import {
  FAKE_COPY_BACK_CHECK,
  FAKE_COPY_BACK_FINDINGS,
  FakeEngine,
  FakePlatform,
  MemoryObjectStorage,
} from "@pitrus/core/testing";
import { ENGINE_NAME } from "@pitrus/engine-postgres";
import { DokployKeyRefused } from "@pitrus/platform-dokploy";
import { S3StorageError } from "@pitrus/storage-s3";

import { createApp } from "./app.js";
import { type Config, readConfig } from "./config.js";
import { defaultMonitoringPorts, type MonitoringPorts } from "./monitoring/monitoring.ports.js";
import { productionPorts, type ProcedurePorts } from "./procedures/ports.js";
import type { UpdatePorts } from "./update/ports.js";

/** Whether the entry plays the scene of the site's screenshots, rather than the end-to-end tests'. */
const SCREENSHOTS = process.env.PITRUS_E2E_SCENE === "screenshots";
/** Whether the platform holds two databases of the same name, in two projects. */
const SAME_NAMES = process.env.PITRUS_E2E_SCENE === "same-names";
/** Whether the adapters of a deployed server answer, but for the trials of the settings. */
const TRIALS_ONLY = process.env.PITRUS_E2E_SCENE === "trials-only";
/** Whether a newer version of Pitrus waits to be installed. */
const UPDATES = process.env.PITRUS_E2E_SCENE === "updates";
/** The key the platform takes. */
const PLATFORM_KEY = Secret.of(process.env.PITRUS_E2E_PLATFORM_KEY ?? "e2e-platform-key");
/** The version of the engine the databases run, and which wrote their chains. */
const ENGINE_VERSION = SCREENSHOTS ? "17" : "1";
// In the screenshots' scene, the engine goes by the name of PostgreSQL's, so that the screens name it as they would on a
// real installation, "PostgreSQL 17", rather than by the fake engine's own name.
const engine = new FakeEngine({ ...(SCREENSHOTS ? { name: ENGINE_NAME } : {}), versions: [ENGINE_VERSION] });
// The summary task of a restore prints what the real one prints: the settings every restored database runs with, a
// table with its rows, a table not counted; in the screenshots' scene, the tables of a shop, without the one the copy
// back's check finds created after the minute restored.
const SUMMARY_TABLES = SCREENSHOTS
  ? [
      ["customers", "2911"],
      ["orders", "18432"],
      ["order_items", "51207"],
      ["products", "640"],
    ]
  : [
      ["orders", "42"],
      ["archive", ""],
    ];
const summary = engine.restoreSummary.bind(engine);
engine.restoreSummary = (database): JobTask => ({
  ...summary(database),
  script: [
    "echo 'pitrus-summary-start\t1'",
    "echo 'pitrus-kept-off\tarchive_mode\toff\tno archiving'",
    "echo 'pitrus-kept-off\tmax_logical_replication_workers\t0\tsubscriptions stopped'",
    "echo 'pitrus-kept-off\tshared_preload_libraries\tpg_stat_statements\tno library that starts jobs'",
    ...SUMMARY_TABLES.map(([table, rows]) => `echo 'pitrus-summary\tshop\tpublic\t${table ?? ""}\t${rows ?? ""}'`),
    "echo 'pitrus-summary-end\t1'",
  ].join("\n"),
});
// The check of a copy back prints what it found: a table created after the minute restored, which the copy back removes.
// In the screenshots' scene, every database of the instance in the order the real check prints them: `postgres`, which
// the engine creates in every instance, then the shop's own, so that the check fills its screen as a real one would.
engine.copyBackFindings = SCREENSHOTS
  ? {
      ...FAKE_COPY_BACK_FINDINGS,
      databases: [
        { name: "postgres", restoredBytes: 7.5 * 1024 ** 2, originalBytes: 7.5 * 1024 ** 2 },
        { name: "shop", restoredBytes: 2.1 * 1024 ** 3, originalBytes: 2.2 * 1024 ** 3 },
      ],
      removed: [
        { database: "shop", kind: "table", name: "public.cart_snapshots" },
        { database: "shop", kind: "index", name: "public.cart_snapshots_created_at_idx" },
      ],
      removedCount: 2,
      space: { freeBytes: 84 * 1024 ** 3, neededBytes: 2.6 * 1024 ** 3 },
    }
  : {
      ...FAKE_COPY_BACK_FINDINGS,
      databases: [{ name: "shop", restoredBytes: 3 * 1024 ** 2, originalBytes: 4 * 1024 ** 2 }],
      removed: [{ database: "shop", kind: "table", name: "public.audit_2027" }],
      removedCount: 1,
    };
// In the screenshots' scene, the shop's applications are connected to the original when the first check of a copy back
// runs; the person stops them, then checks again, and the copy back is planned from that second check, which finds
// none (the platform's session below). They are gone by the copy, which the fake engine refuses while a client is
// connected.
const CONNECTED = SCREENSHOTS
  ? [
      { database: "shop", account: "shop", application: "storefront", client: "storefront-1" },
      { database: "shop", account: "shop", application: "order-worker", client: "order-worker-1" },
    ]
  : [];
/** The line of a check task that prints what it found, with the clients connected to the original when it runs. */
const foundLine = (connected: typeof CONNECTED): string => {
  const found = { ...engine.copyBackFindings, sessions: [...engine.copyBackFindings.sessions, ...connected] };
  return `echo '${FAKE_COPY_BACK_CHECK} ${JSON.stringify(found)}'`;
};
const check = engine.copyBackCheck.bind(engine);
engine.copyBackCheck = (restored, original, workPath): JobTask => {
  const task = check(restored, original, workPath);
  return { ...task, script: [task.script, foundLine(CONNECTED)].join("\n") };
};
if (SCREENSHOTS) {
  // The fake engine reads the start-up only of its own images: the scene's databases run the image of PostgreSQL 17.
  const restoredStartup = engine.restoredStartup.bind(engine);
  engine.restoredStartup = (original, copy) => restoredStartup(original, { ...copy, image: "fake-database:17" });
}
const platform = new FakePlatform({
  engine,
  apiKey: PLATFORM_KEY,
  // The agent's download task of a restore: it writes each object it was given to its file, decrypted.
  agentCommand: (command, task, work) => {
    if (command !== "restore-fetch") return 127;
    for (const object of JSON.parse(task.files?.[0]?.content ?? "[]") as { file: string }[]) {
      work.set(object.file, "decrypted");
    }
    return 0;
  },
});
if (SCREENSHOTS) {
  for (const name of ["shop", "crm", "analytics"]) {
    platform.addDatabase({
      name,
      engine: engine.name,
      image: "postgres:17",
      place: ["Storefront", "production"],
      mainPassword: Secret.of(`e2e-main-password-of-${name}`),
    });
  }
} else if (SAME_NAMES) {
  for (const project of ["Shop", "Blog"]) {
    platform.addDatabase({
      name: "database",
      place: [project, "production"],
      host: `${project.toLowerCase()}-database-3f9c1e`,
      mainPassword: Secret.of(`e2e-main-password-of-${project}`),
    });
  }
} else {
  for (const name of ["orders", "billing"]) {
    platform.addDatabase({ name, mainPassword: Secret.of(`e2e-main-password-of-${name}`) });
  }
  // A database on another server of the platform, which the platform shows by its name.
  platform.addDatabase({
    name: "archive",
    server: serverRef("server-2"),
    serverName: "production",
    mainPassword: Secret.of("e2e-main-password-of-archive"),
  });
  // `orders` sets in its files a setting that runs a command: its protection notes it, with the remedy.
  engine.database("orders").commandsInFiles = ["on-restore"];
}
/** How long the screenshots' scene holds a restore's download job: long enough to see its procedure in progress. */
const RESTORE_HELD_FOR = 20_000;
if (SCREENSHOTS) {
  /** The job of the first check of a copy back: the only one that runs while the shop's applications are connected. */
  let firstCheck: string | undefined;
  const open = platform.open.bind(platform);
  platform.open = (apiKey) => {
    const session = open(apiKey);
    return {
      ...session,
      apply: async (step, observed, onCreated) => {
        if (step.kind === "run-job" && step.job.tasks.some((task) => task.script.includes(RESTORE_FETCH_COMMAND))) {
          await new Promise((resolve) => setTimeout(resolve, RESTORE_HELD_FOR));
        }
        if (step.kind === "run-job" && step.job.tasks.some((task) => task.name === COPY_BACK_CHECK_TASK)) {
          firstCheck ??= step.job.name;
          if (step.job.name !== firstCheck) {
            const tasks = step.job.tasks.map((task) =>
              task.name === COPY_BACK_CHECK_TASK
                ? { ...task, script: task.script.replace(foundLine(CONNECTED), foundLine([])) }
                : task,
            );
            return session.apply({ ...step, job: { ...step.job, tasks } }, observed, onCreated);
          }
        }
        return session.apply(step, observed, onCreated);
      },
    };
  };
}
const storage = new MemoryObjectStorage();
/** The settings of the agents described to the person in manual mode, by name. */
const described = new Map<string, readonly TaskVariable[]>();
const describe = platform.describe.bind(platform);
platform.describe = (step, known) => {
  if (step.kind === "deploy-agent") described.set(step.agent.name, step.agent.settings);
  // The fake platform's instructions take the messages of the Dokploy adapter, which the interface translates.
  const instruction = describe(step, known);
  return { ...instruction, message: instruction.message.replace(/^fake\./u, "dokploy.") };
};
let sequence = 0;
const LINEAGE = lineage("1");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The chains the fake agent wrote of each database it tracks, by database. */
const chains = new Map<string, ChainId[]>();

const position = (at: number) => logPosition(`${LINEAGE}/${String(at).padStart(12, "0")}`);

/** A chain to write: its full backup ends `from` minutes ago, its segments go on up to `to` minutes ago. */
interface ChainSpan {
  readonly suffix: string;
  readonly from: number;
  readonly to: number;
}

/**
 * How the chains of a database are cut: the minutes of log a segment holds, the last one ending sooner; and the minutes
 * ago that position 0 of the lineage stands for, beyond the oldest chain, so that positions grow with time, ten a
 * minute, across the chains of the lineage.
 */
interface ChainShape {
  readonly segment: number;
  readonly base: number;
}

/** What the fake agent writes of a database it starts tracking. */
interface Chains {
  readonly spans: readonly ChainSpan[];
  readonly shape: ChainShape;
}

/** The end-to-end tests' chains: an hour ago for twenty minutes, then ten minutes of log lost, then up to now. */
const TESTS_CHAINS: Chains = {
  spans: [
    { suffix: "a", from: 60, to: 40 },
    { suffix: "b", from: 30, to: 0 },
  ],
  shape: { segment: 1, base: 120 },
};

/** The nights the screenshots' scene writes a chain of, the last first counted back. */
const NIGHTS = 4;

/**
 * The screenshots' chains, `now` on a whole minute: one a night at 02:00 local time for the last {@link NIGHTS}
 * nights, each up to the next one, the last up to now, with a segment an hour.
 */
function nightlyChains(now: number): Chains {
  const night = new Date(now);
  night.setHours(2, 0, 0, 0);
  if (night.getTime() > now) night.setDate(night.getDate() - 1);
  const fulls: number[] = [];
  for (let back = NIGHTS - 1; back >= 0; back -= 1) {
    const full = new Date(night);
    full.setDate(full.getDate() - back);
    fulls.push(Math.round((now - full.getTime()) / MINUTE));
  }
  const spans = fulls.map((from, index) => ({
    suffix: String.fromCharCode(97 + index),
    from,
    to: fulls[index + 1] ?? 0,
  }));
  return { spans, shape: { segment: 60, base: (fulls[0] ?? 0) + 60 } };
}

/**
 * Writes one chain of a database, as the agent writes it, with its key sealed to the master public key; the index
 * names the database `databaseName`.
 */
async function writeChain(
  agent: string,
  database: string,
  databaseName: string,
  signingKey: SigningKey,
  master: string,
  span: ChainSpan,
  shape: ChainShape,
  now: number,
): Promise<ChainId> {
  const chain = chainId(`c${span.suffix}${database.slice(-6)}`);
  const at = (minutesAgo: number) => new Date(now - minutesAgo * MINUTE);
  // Positions grow with time, ten a minute: the chains of the lineage follow each other.
  const positionAt = (minutesAgo: number) => position((shape.base - minutesAgo) * 10);
  const chainKey = await ageStreamEncryption.generateKeyPair();
  const sealed = await sealChainKey(ageStreamEncryption, chainKey.privateKey, parsePublicKey(master));
  const ids = { agent: agentId(agent), database: databaseId(database), chain };
  await storage.put(sealedKeyKey(ids.agent, ids.database, chain), sealed);
  const content = new Uint8Array([1, 2, 3]);
  const object = { size: content.length, digest: digestOf(content), encryptedWith: chain };
  await storage.put(backupKey(ids.agent, ids.database, chain, 0), content);
  await storage.put(basisKey(ids.agent, ids.database, chain, 0), content);
  const entries: IndexEntry[] = [
    {
      place: "backup",
      number: 0,
      kind: "full",
      form: "physical",
      // The backup starts where the chain's first segment starts, and ends within it: the log covers it.
      start: positionAt(span.from),
      end: position((shape.base - span.from) * 10 + 5),
      times: timeRange(at(span.from + 2), at(span.from)),
      ...object,
    },
    { place: "basis", number: 0, ...object },
  ];
  for (let minute = span.from; minute > span.to; minute -= shape.segment) {
    const end = Math.max(minute - shape.segment, span.to);
    const name = `seg-${String(shape.base - minute).padStart(6, "0")}`;
    await storage.put(segmentKey(ids.agent, ids.database, LINEAGE, name, chain), content);
    const times = timeRange(at(minute), at(end));
    entries.push({
      place: "segment",
      name,
      start: positionAt(minute),
      end: positionAt(end),
      received: times,
      changes: times,
      ...object,
    });
  }
  const writer = ChainIndexWriter.start(
    ids,
    {
      engine: { name: engine.name, version: ENGINE_VERSION },
      lineage: LINEAGE,
      chainKey: chainKey.publicKey,
      sealedKey: { size: sealed.length, digest: digestOf(sealed) },
      databaseName,
    },
    signingKey,
  );
  const part = writer.write(entries, at(span.to));
  await storage.put(part.key, part.bytes);
  return chain;
}

function valueOf(settings: readonly { name: string; value: string | Secret }[], name: string): string | undefined {
  const value = settings.find((variable) => variable.name === name)?.value;
  return value === undefined ? undefined : typeof value === "string" ? value : value.reveal();
}

const NEWER = "1.3.0";
/** The image of the agents that the newer version of Pitrus installs. */
const newerAgent = (agentImage: string | undefined) => agentImage?.replace(/:[^:/]+$/u, `:${NEWER}`);
/** Whether an agent ran the newer version, then went back to the former one: the newer one works from then on. */
const tried = { newer: false, wentBack: false };

/** The settings of the agents that write a state: in the updates' scene, not of one whose new version does not start. */
function writing(): (readonly TaskVariable[])[] {
  const deployed = [...platform.agents.values()].filter((agent) => {
    const newer = UPDATES && agent.image === newerAgent(config.agentImage);
    if (newer) tried.newer = true;
    else if (tried.newer) tried.wentBack = true;
    return !newer || tried.wentBack;
  });
  return [...deployed.map((agent) => agent.settings), ...described.values()];
}

/** What each agent of the fake platform would write: its databases, released once abandoned. */
async function writeStates(): Promise<void> {
  for (const settings of writing()) {
    const id = valueOf(settings, "PITRUS_AGENT_ID");
    const key = valueOf(settings, "PITRUS_AGENT_SIGNING_KEY");
    if (id === undefined || key === undefined) {
      continue;
    }
    const listed = JSON.parse(valueOf(settings, "PITRUS_DATABASES") ?? "[]") as {
      id: string;
      name?: string;
      platform?: { id: string };
      abandoned: boolean;
    }[];
    const master = valueOf(settings, "PITRUS_MASTER_PUBLIC_KEY");
    for (const database of listed) {
      if (!database.abandoned && master !== undefined && !chains.has(database.id)) {
        // The screenshots' chains end on a whole minute, so that each night's full backup is at 02:00 sharp.
        const now = SCREENSHOTS ? Math.floor(Date.now() / MINUTE) * MINUTE : Date.now();
        const { spans, shape } = SCREENSHOTS ? nightlyChains(now) : TESTS_CHAINS;
        // The real agent names a database as the platform does; the tests' index names it by its identifier.
        const name = SCREENSHOTS
          ? (database.name ?? platform.databases.get(databaseRef(database.platform?.id ?? ""))?.name ?? database.id)
          : database.id;
        const written: ChainId[] = [];
        for (const span of spans) {
          written.push(await writeChain(id, database.id, name, SigningKey.parse(key), master, span, shape, now));
        }
        chains.set(database.id, written);
      }
    }
    const databases: DatabaseState[] = listed.map((database) => {
      const written = chains.get(database.id) ?? [];
      return {
        database: databaseId(database.id),
        chains: written.map((chain) => ({ chain, parts: 1 })),
        ...(written.length === 0 ? {} : { lastUpload: new Date() }),
        // A healthy agent of the screenshots: its uploads a few seconds behind, some log retained for it.
        ...(SCREENSHOTS && written.length > 0 ? { uploadLagSeconds: 4, retainedLogBytes: 48 * 1024 ** 2 } : {}),
        ...(database.abandoned ? { released: true } : {}),
      };
    });
    sequence += 1;
    const state = { agent: agentId(id), sequence, written: new Date(), databases };
    await storage.put(stateKey(agentId(id), sequence), writeAgentState(state, SigningKey.parse(key)));
  }
}

const config = readConfig(process.env);
/** The storage a trial writes to and reads back. */
function trialStorage(bucket: string): MemoryObjectStorage {
  const trial = new MemoryObjectStorage();
  if (bucket === "refused-bucket") {
    trial.put = () => Promise.reject(new S3StorageError("write", 404, "NoSuchBucket", "trial"));
  }
  return trial;
}

/** The platform a trial calls once: it takes its key, and refuses any other as the platform's adapter says it. */
function trialPlatform(): FakePlatform {
  const trial = new FakePlatform();
  const open = trial.open.bind(trial);
  trial.open = (apiKey) => {
    if (!PLATFORM_KEY.equals(apiKey)) throw new DokployKeyRefused();
    return open(apiKey);
  };
  return trial;
}

// The monitoring reads the same bucket in memory, with the same engine, and sends its alerts nowhere: it computes the
// restore window the restore screen shows.
const deployed = { ports: productionPorts(), monitoring: defaultMonitoringPorts() };
const ports: ProcedurePorts = {
  ...(TRIALS_ONLY ? deployed.ports : { engine, storage: () => storage }),
  platform: (url, rule, patience) =>
    patience === "trial" ? trialPlatform() : TRIALS_ONLY ? deployed.ports.platform(url, rule) : platform,
};
const monitoring: MonitoringPorts = {
  ...(TRIALS_ONLY
    ? deployed.monitoring
    : {
        // The bucket in memory as a protected one: a key that only writes, versions kept (docs/adr/0035). In the
        // screenshots' scene, with the lifecycle rules Pitrus guides to, so that nothing is said of them.
        inspect: (access, _rule, now) =>
          Promise.resolve({
            checkedAt: now,
            deletes: false,
            erases: false,
            versioning: "enabled",
            lifecycle: SCREENSHOTS
              ? lifecycleGuide({
                  prefix: `${access.prefix}/`,
                  keep: access.keepDays * DAY,
                  fullEvery: DEFAULT_BACKUP_SCHEDULE.fullEvery,
                })
              : [],
          }),
        send: (url) =>
          url.reveal().includes("refused") ? Promise.reject(new Error("The channel refuses.")) : Promise.resolve(),
        engine: (name) => (name === engine.name ? engine : undefined),
      }),
  storage: (access, rule, patience) =>
    patience === "trial"
      ? trialStorage(access.bucket)
      : TRIALS_ONLY
        ? deployed.monitoring.storage(access, rule)
        : storage,
};
/** The container the server runs in, by which the fake platform finds its service. */
const CONTAINER = "e2e000000000";
const image = (version: string) => `registry.example.invalid/pitrus/pitrus-server:${version}@sha256:${"0".repeat(64)}`;
const updates: UpdatePorts = {
  latest: () => Promise.resolve(UPDATES ? { version: NEWER, image: image(NEWER) } : undefined),
  container: CONTAINER,
};
const listen = async (running: Config) => {
  const started = await createApp(running, { ports, monitoring, updates });
  await started.listen(running.port, running.host);
  return started;
};
if (UPDATES) {
  platform.ownService = { container: CONTAINER, image: image(config.version ?? "") };
  const after = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  /** The platform replaces the server: nothing answers for a while, then the new version does. */
  const replace = async (): Promise<void> => {
    await after(1_500);
    const closed = app.close();
    app.getHttpServer().closeAllConnections();
    await closed;
    await after(3_000);
    app = await listen({ ...config, version: NEWER, agentImage: newerAgent(config.agentImage) });
  };
  let asked = 0;
  const open = platform.open.bind(platform);
  platform.open = (apiKey) => {
    const session = open(apiKey);
    return {
      ...session,
      updateOwnImage: (container, wanted) => {
        asked += 1;
        platform.ownImageRefusal = asked === 1 ? "unseen" : undefined;
        platform.ownImageEnd = async () => {
          if (asked === 2) {
            await after(1_500);
            return "failed";
          }
          await replace();
          // The process that asked is gone by then.
          return new Promise(() => undefined);
        };
        return session.updateOwnImage(container, wanted);
      },
    };
  };
}
let app = await listen(config);
setInterval(() => {
  writeStates().catch((error: unknown) => {
    // On the error output, which the end-to-end tests show: the message of a fake carries no secret.
    process.stderr.write(`The fake agent could not write a state: ${String(error)}\n`);
  });
}, 500);
new Logger("Pitrus").log(`End-to-end server listening on ${config.host}:${String(config.port)}`);
