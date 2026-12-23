import {
  ageStreamEncryption,
  agentId,
  agentKey,
  backupKey,
  basisKey,
  certifyAgent,
  type ChainId,
  chainId,
  ChainIndexWriter,
  databaseId,
  deriveCertificationKey,
  type IndexEntry,
  type JobTask,
  type KeyPair,
  lineage,
  logPosition,
  measuredStream,
  type PlatformStep,
  procedureId,
  type RestorePlan,
  type RestoreRequest,
  PrivateKey,
  resourceName,
  RESTORE_FETCH_VARIABLES,
  type RestoreInputs,
  sealChainKey,
  sealedKeyKey,
  Secret,
  segmentKey,
  SigningKey,
  timeRange,
} from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { KeepingSession } from "./keeping-session.js";
import { CliError, main, readCliSettings } from "./main.js";
import { OutsideWindowError, restore, RestoreFailedError } from "./restore.js";

let masterKey: PrivateKey;
beforeAll(async () => {
  masterKey = (await ageStreamEncryption.generateKeyPair()).privateKey;
});

const ARGS = [
  "--database",
  "orders",
  "--repository-database",
  "orders-1",
  "--target",
  "2026-12-19T10:31Z",
  "--id",
  "s11restore1",
  "--agent-image",
  "pitrus-agent:dev",
];

function environment(): Record<string, string> {
  return {
    DOKPLOY_URL: "https://dokploy.invalid",
    DOKPLOY_API_KEY: "member-key-of-the-test",
    PITRUS_MASTER_PRIVATE_KEY: masterKey.reveal(),
    PITRUS_S3_ENDPOINT: "https://storage.invalid",
    PITRUS_S3_REGION: "garage",
    PITRUS_S3_BUCKET: "backups",
    PITRUS_S3_ACCESS_KEY: "access-key-of-the-test",
    PITRUS_S3_SECRET_KEY: "secret-key-of-the-test",
  };
}

function problems(args: readonly string[], given: Record<string, string>): string {
  try {
    readCliSettings(args, given);
  } catch (error) {
    if (error instanceof CliError) return error.message;
    throw error;
  }
  throw new Error("The settings were not refused.");
}

// Real work in each restore: chain keys made and sealed to the master key, a repository's objects encrypted, an index
// signed, then the keys opened and the restore planned and run on the fakes. Under 200 ms alone; more than the 5 s of
// Vitest once the machine is loaded. The times of the restores are given, never read from a clock.
const HEAVY = { timeout: 30_000 };

describe("the settings of the tool", () => {
  it("reads the arguments and the environment, the storage given to the job with its keys as secrets", () => {
    const settings = readCliSettings(ARGS, environment());
    expect(settings.target.toISOString()).toBe("2026-12-19T10:31:00.000Z");
    expect(settings.onStop).toBe("delete-jobs");
    expect(readCliSettings([...ARGS, "--keep-jobs"], environment()).onStop).toBe("keep-jobs");
    expect(problems([...ARGS, "--keep-jobs", "--clean-up"], environment())).toContain("exclude each other");
    expect(problems([...ARGS, "--version", "17"], environment())).toContain("version");
    const keys = settings.storageVariables.filter((variable) => variable.value instanceof Secret);
    expect(keys.map((variable) => variable.name)).toEqual(["PITRUS_S3_ACCESS_KEY", "PITRUS_S3_SECRET_KEY"]);
    expect(readCliSettings([...ARGS, "--clean-up"], environment()).onStop).toBe("clean-up");
    expect(settings.jobLogs).toBeUndefined();
    expect(settings.image).toBeUndefined();
    expect(readCliSettings([...ARGS, "--image", "postgres:17.6"], environment()).image).toBe("postgres:17.6");
    expect(readCliSettings([...ARGS, "--job-logs", "/tmp/jobs.log"], environment()).jobLogs).toBe("/tmp/jobs.log");
    expect(settings.creationLock).toBeUndefined();
    const locked = { ...environment(), PITRUS_DOKPLOY_CREATION_LOCK: "/tmp/pitrus-locks" };
    expect(readCliSettings(ARGS, locked).creationLock).toBe("/tmp/pitrus-locks");
  });

  it("refuses wrong settings by name, quoting no value", () => {
    const given = { ...environment(), DOKPLOY_API_KEY: "", PITRUS_MASTER_PRIVATE_KEY: "AGE-SECRET-KEY-1NOTAKEY" };
    const args = ARGS.map((arg) => (arg === "2026-12-19T10:31Z" ? "2026-12-19T10:31:30Z" : arg)).concat("--debug");
    const message = problems(args, given);
    expect(message).toContain("DOKPLOY_API_KEY is missing");
    expect(message).toContain("PITRUS_MASTER_PRIVATE_KEY is not");
    expect(message).not.toContain("NOTAKEY");
    expect(problems(ARGS.slice(0, -2), environment())).toContain("--agent-image is missing");
    const seconds = ARGS.map((arg) => (arg === "2026-12-19T10:31Z" ? "2026-12-19T10:31:30Z" : arg));
    expect(problems(seconds, environment())).toContain("--target is a minute in UTC");
    const local = ARGS.map((arg) => (arg === "2026-12-19T10:31Z" ? "2026-12-19T11:31+01:00" : arg));
    expect(problems(local, environment())).toContain("--target is a minute in UTC");
    const id = ARGS.map((arg) => (arg === "s11restore1" ? "S11 restore" : arg));
    expect(problems(id, environment())).toContain("--id");
  });
});

describe("a session that keeps the logs of the jobs", () => {
  it("passes on what a step created, both ways", async () => {
    const key = Secret.of("key");
    const platform = new FakePlatform({ apiKey: key });
    const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    const session = new KeepingSession(platform.open(key));
    const step: PlatformStep = {
      kind: "create-database",
      name: resourceName({ purpose: "restore", owner: "k0" }),
      like: original.ref,
    };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error(`The creation is ${observed.state}.`);
    const created: string[] = [];
    await session.apply(step, observed, (resource) => {
      created.push(resource);
      return Promise.resolve();
    });
    expect(created).toHaveLength(1);
    await session.observe(step, created);
    expect(platform.observedCreated).toEqual([created]);
  });

  it("reads every task's logs before the job is deleted, once", async () => {
    const key = Secret.of("key");
    const platform = new FakePlatform({ apiKey: key });
    const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    const session = new KeepingSession(platform.open(key));
    const job = resourceName({ purpose: "restore", owner: "k1", detail: "open" });
    const run: PlatformStep = {
      kind: "run-job",
      job: {
        name: job,
        database: { ref: original.ref },
        agentImage: "agent:1",
        tasks: [
          { name: "first", image: "agent", script: "# one", variables: [], network: false, after: [] },
          { name: "summary", image: "agent", script: "# two", variables: [], network: false, after: ["first"] },
        ],
      },
    };
    const carry = async (step: PlatformStep): Promise<void> => {
      const observed = await session.observe(step);
      if (observed.state === "pending") await session.apply(step, observed);
    };
    await carry(run);
    await carry({ kind: "delete-job", name: job, server: original.server });
    await carry({ kind: "delete-job", name: job, server: original.server });
    // Each task's lines, its exit code among them, kept once though the deletion was carried out twice.
    expect(
      session.kept.map((logs) => [logs.task, logs.lines.some((line) => line.endsWith(` ${logs.task} 0`))]),
    ).toEqual([
      ["first", true],
      ["summary", true],
    ]);
    expect(await session.readJob(job)).toBeUndefined();
  });

  it("keeps them once when a deletion fails and is carried out again", async () => {
    const key = Secret.of("key");
    const platform = new FakePlatform({ apiKey: key });
    const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    const session = new KeepingSession(platform.open(key));
    const job = resourceName({ purpose: "restore", owner: "k2", detail: "open" });
    const run: PlatformStep = {
      kind: "run-job",
      job: {
        name: job,
        database: { ref: original.ref },
        agentImage: "agent:1",
        tasks: [{ name: "only", image: "agent", script: "# one", variables: [], network: false, after: [] }],
      },
    };
    const carry = async (step: PlatformStep): Promise<void> => {
      const observed = await session.observe(step);
      if (observed.state === "pending") await session.apply(step, observed);
    };
    await carry(run);
    let failures = 1;
    platform.beforePart = (kind) => {
      if (kind === "delete-job" && failures > 0) {
        failures -= 1;
        throw new Error("The platform failed the deletion.");
      }
    };
    await expect(carry({ kind: "delete-job", name: job, server: original.server })).rejects.toThrow(
      /failed the deletion/u,
    );
    await carry({ kind: "delete-job", name: job, server: original.server });
    expect(session.kept.map((logs) => logs.task)).toEqual(["only"]);
  });
});

describe("a restore", HEAVY, () => {
  it("is refused before anything is created when the repository does not restore to the minute", async () => {
    const key = Secret.of("key");
    const platform = new FakePlatform({ apiKey: key, engine: new FakeEngine() });
    const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    const session = platform.open(key);
    const before = await session.listDatabases();
    await expect(
      restore({
        session,
        storage: new MemoryObjectStorage(),
        storageVariables: [],
        masterKey,
        engine: new FakeEngine(),
        database: original.ref,
        repositoryDatabase: databaseId("orders-1"),
        target: new Date("2026-12-19T10:31:00Z"),
        id: procedureId("s11restore1"),
        agentImage: "agent:1",
        now: new Date("2026-12-19T12:00:00Z"),
      }),
    ).rejects.toBeInstanceOf(OutsideWindowError);
    expect(await session.listDatabases()).toEqual(before);
  });
});

/** An instant some minutes after the start of the tests' day. */
function at(minutes: number): Date {
  return new Date(Date.UTC(2026, 11, 19, 10, 0, 0) + minutes * 60_000);
}

/** A position of the fake engine. */
function position(index: number): ReturnType<typeof logPosition> {
  return logPosition(`1/${String(index).padStart(12, "0")}`);
}

async function stored(
  storage: MemoryObjectStorage,
  key: string,
  content: string,
  pair: KeyPair,
  chain: ChainId,
): Promise<{ key: string; size: number; digest: never; encryptedWith: ChainId }> {
  const encrypted = await ageStreamEncryption.encrypt(
    new Response(new TextEncoder().encode(content)).body ?? new ReadableStream(),
    [pair.publicKey],
  );
  const { stream, measure } = measuredStream(encrypted);
  await storage.put(key, stream);
  return { ...((await measure) as { key: string; size: number; digest: never }), encryptedWith: chain };
}

/** Where a chain's backup and segments lie: positions of the fake engine and minutes of the tests' day. */
interface ChainLayout {
  readonly backup: { readonly start: number; readonly end: number; readonly from: number };
  /** Each segment of ten positions by its first position, received in the minute after `from`. */
  readonly segments: readonly { readonly start: number; readonly from: number }[];
  readonly written: number;
}

/**
 * Two chains apart, each a full backup and the log after it, the second's minutes later; or bridged, the first
 * chain's log going on in the second's index, encrypted with its key, before the second chain's full backup, as the
 * agent lists the log it uploads after a change of chain.
 */
const LAYOUTS: Readonly<Record<"apart" | "bridged", readonly [ChainLayout, ChainLayout]>> = {
  apart: [
    {
      backup: { start: 0, end: 5, from: 0 },
      segments: [0, 10, 20, 30, 40].map((start, index) => ({ start, from: index + 1 })),
      written: 7,
    },
    {
      backup: { start: 100, end: 105, from: 60 },
      segments: [100, 110, 120, 130, 140].map((start, index) => ({ start, from: 61 + index })),
      written: 67,
    },
  ],
  bridged: [
    {
      backup: { start: 0, end: 5, from: 0 },
      segments: [
        { start: 0, from: 1 },
        { start: 10, from: 2 },
      ],
      written: 3,
    },
    {
      backup: { start: 32, end: 35, from: 6 },
      segments: [
        { start: 20, from: 3 },
        { start: 30, from: 6 },
        { start: 40, from: 7 },
      ],
      written: 8,
    },
  ],
};

/**
 * A repository as an agent writes it, for the master key of the tests: two chains of one database, `b` after `a`,
 * laid out as asked. Returns the chain keys and the content of each object before its encryption.
 */
async function repository(
  master: KeyPair,
  layout: "apart" | "bridged" = "apart",
): Promise<{ storage: MemoryObjectStorage; chainKeys: Map<string, string>; contents: Map<string, string> }> {
  const storage = new MemoryObjectStorage();
  const agent = agentId("agent-1");
  const database = databaseId("orders-1");
  const signingKey = SigningKey.generate();
  await storage.put(
    agentKey(agent),
    certifyAgent(
      { agent, signingKey: signingKey.verifyingKey, issued: at(0) },
      deriveCertificationKey(master.privateKey),
    ),
  );
  const chainKeys = new Map<string, string>();
  const contents = new Map<string, string>();
  const object = async (key: string, content: string, keys: KeyPair, chain: ChainId) => {
    contents.set(key, content);
    return stored(storage, key, content, keys, chain);
  };
  for (const [index, name] of ["a", "b"].entries()) {
    const chain = chainId(name);
    const placed = LAYOUTS[layout][index];
    if (placed === undefined) throw new Error("No layout.");
    const keys = await ageStreamEncryption.generateKeyPair();
    chainKeys.set(name, keys.privateKey.reveal());
    const sealed = measuredStream(
      new Response(await sealChainKey(ageStreamEncryption, keys.privateKey, master.publicKey)).body ??
        new ReadableStream(),
    );
    await storage.put(sealedKeyKey(agent, database, chain), sealed.stream);
    const writer = ChainIndexWriter.start(
      { agent, database, chain },
      {
        engine: { name: "fake", version: "1" },
        lineage: lineage("1"),
        chainKey: keys.publicKey,
        sealedKey: await sealed.measure,
        ...(index === 0 ? {} : { previousChain: chainId("a") }),
      },
      signingKey,
    );
    const { backup } = placed;
    const entries: IndexEntry[] = [
      {
        place: "backup",
        number: 0,
        kind: "full",
        form: "physical",
        start: position(backup.start),
        end: position(backup.end),
        times: timeRange(at(backup.from), at(backup.from + 1)),
        ...(await object(backupKey(agent, database, chain, 0), `backup ${name}`, keys, chain)),
      },
      {
        place: "basis",
        number: 0,
        ...(await object(basisKey(agent, database, chain, 0), `basis ${name}`, keys, chain)),
      },
    ];
    for (const segment of placed.segments) {
      const segmentName = `seg-${String(segment.start).padStart(6, "0")}`;
      entries.push({
        place: "segment",
        name: segmentName,
        start: position(segment.start),
        end: position(segment.start + 10),
        received: timeRange(at(segment.from), at(segment.from + 1)),
        changes: timeRange(at(segment.from), at(segment.from + 1)),
        ...(await object(
          segmentKey(agent, database, lineage("1"), segmentName, chain),
          `log ${name} ${String(segment.start)}`,
          keys,
          chain,
        )),
      });
    }
    const part = writer.write(entries, at(placed.written), false);
    await storage.put(part.key, part.bytes);
  }
  return { storage, chainKeys, contents };
}

/** The inputs a restore wrote for its download, read as the fetch task reads them: by the key its job names. */
function inputsOf(storage: MemoryObjectStorage, task: JobTask): RestoreInputs {
  const key = task.variables.find((variable) => variable.name === RESTORE_FETCH_VARIABLES.inputsKey)?.value;
  const bytes = typeof key === "string" ? storage.peek(key) : undefined;
  return bytes === undefined
    ? { format: 1, type: "restore-inputs", objects: [], files: [] }
    : (JSON.parse(new TextDecoder().decode(bytes)) as RestoreInputs);
}

describe("a restore with the fakes of the core", HEAVY, () => {
  /** A world: the repository, a platform with the original, and what the download task was given. */
  async function world(exitCode: number, layout: "apart" | "bridged" = "apart") {
    const master = await ageStreamEncryption.generateKeyPair();
    const { storage, chainKeys, contents } = await repository(master, layout);
    const key = Secret.of("member-key");
    const fetched: JobTask[] = [];
    /** The inputs each download read, kept: the restore deletes them at its end. */
    const read: RestoreInputs[] = [];
    const engine = new FakeEngine({ versions: ["1"] });
    const platform = new FakePlatform({
      apiKey: key,
      engine,
      agentCommand: (command, task, work) => {
        if (command !== "restore-fetch") return 127;
        fetched.push(task);
        const inputs = inputsOf(storage, task);
        read.push(inputs);
        for (const object of inputs.objects) work.set(object.file, "decrypted");
        return exitCode;
      },
    });
    const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main-password-of-the-test") });
    const secrets: string[] = [];
    const options = {
      session: platform.open(key),
      storage,
      storageVariables: [{ name: "PITRUS_S3_SECRET_KEY", value: Secret.of("storage-secret-of-the-test") }],
      masterKey: master.privateKey,
      engine,
      database: original.ref,
      repositoryDatabase: databaseId("orders-1"),
      target: at(3),
      id: procedureId("cli1"),
      agentImage: "agent:1",
      now: at(200),
      onSecret: (secret: Secret) => {
        secrets.push(secret.reveal());
      },
    };
    return { platform, chainKeys, contents, storage, fetched, read, secrets, options, engine };
  }

  it("opens the keys of the chains the minute reads alone, gives the masks first, and restores", async () => {
    const { chainKeys, fetched, secrets, options } = await world(0);
    const outcome = await restore(options);
    expect(outcome.result.state).toBe("finished");
    const given = fetched[0]?.variables.find((variable) => variable.name === "PITRUS_CHAIN_KEYS")?.value;
    if (!(given instanceof Secret)) throw new Error("No chain keys given to the download.");
    expect(Object.keys(JSON.parse(given.reveal()) as object)).toEqual(["a"]);
    expect(secrets).toContain(chainKeys.get("a"));
    expect(secrets).not.toContain(chainKeys.get("b"));
    expect(secrets).toContain("main-password-of-the-test");
    // The jobs are gone, their logs kept.
    expect(outcome.logs.map((logs) => logs.task)).toContain("fetch");
  });

  it("opens the keys of both chains for a minute whose log the next chain lists, each object opened by its own", async () => {
    const { chainKeys, contents, storage, fetched, read, secrets, options } = await world(0, "bridged");
    // Minute 4 of the first chain: its log is in segment 20, uploaded after the second chain began, with its key.
    const outcome = await restore({ ...options, target: at(4) });
    expect(outcome.result.state).toBe("finished");
    const task = fetched[0];
    const given = task?.variables.find((variable) => variable.name === "PITRUS_CHAIN_KEYS")?.value;
    if (task === undefined || !(given instanceof Secret)) throw new Error("No chain keys given to the download.");
    const keys = JSON.parse(given.reveal()) as Record<string, string>;
    expect(Object.keys(keys)).toEqual(["a", "b"]);
    expect(secrets).toEqual(expect.arrayContaining([chainKeys.get("a"), chainKeys.get("b")]));
    // Each object the task is told to fetch opens with the key of the chain it names, to the content written.
    const listed = read[0]?.objects ?? [];
    expect(listed.length).toBeGreaterThan(0);
    // The inputs are gone once the restore ends: its key may delete.
    const left: string[] = [];
    for await (const key of storage.list("restores/")) left.push(key);
    expect(left).toEqual([]);
    expect(new Set(listed.map((item) => item.encryptedWith))).toEqual(new Set(["a", "b"]));
    for (const item of listed) {
      const object = await storage.get(item.key);
      const key = keys[item.encryptedWith];
      if (object === undefined || key === undefined) throw new Error(`No object or key for ${item.key}.`);
      const plain = await ageStreamEncryption.decrypt(object.content, [PrivateKey.parse(key)]);
      expect(await new Response(plain).text()).toBe(contents.get(item.key));
    }
  });

  it("deletes the jobs of a restore that stops, their logs read first, and keeps the copy", async () => {
    const { platform, options } = await world(1);
    const outcome = await restore(options);
    expect(outcome.result.state).toBe("blocked");
    expect(outcome.cleanedUp?.state).toBe("finished");
    expect(platform.jobs.size).toBe(0);
    expect(outcome.logs.map((logs) => logs.task)).toContain("fetch");
    expect(await options.session.readDatabase({ name: outcome.copy as never })).toBeDefined();
  });

  it("keeps them when asked, naming the kinds of secrets they hold; deletes the copy too with clean-up", async () => {
    const kept = await world(1);
    const outcome = await restore({ ...kept.options, onStop: "keep-jobs" });
    expect(outcome.cleanedUp).toBeUndefined();
    expect(kept.platform.jobs.size).toBe(1);
    expect(outcome.keptJobs?.[0]?.secrets).toEqual(["PITRUS_CHAIN_KEYS", "PITRUS_S3_SECRET_KEY"]);
    const cleaned = await world(1);
    const all = await restore({ ...cleaned.options, onStop: "clean-up" });
    expect(cleaned.platform.jobs.size).toBe(0);
    expect(await cleaned.options.session.readDatabase({ name: all.copy as never })).toBeUndefined();
  });

  it("names as kept only the jobs that are left, the fill's deleted before the open failed", async () => {
    const { platform, options, engine } = await world(0);
    const run = engine.runTask.bind(engine);
    engine.runTask = (task) => (task.name === "finish" ? 1 : run(task));
    const outcome = await restore({ ...options, onStop: "keep-jobs" });
    expect(outcome.result.state).toBe("blocked");
    expect([...platform.jobs.keys()]).toEqual([`pitrus-restore-${String(options.id)}-open`]);
    expect(outcome.keptJobs?.map((job) => job.job)).toEqual([...platform.jobs.keys()]);
  });

  it("creates the copy on the image it is given", async () => {
    const { options } = await world(0);
    const outcome = await restore({ ...options, image: "fake-db:2" });
    expect(outcome.result.state).toBe("finished");
    expect((await options.session.readDatabase({ name: outcome.copy as never }))?.image).toBe("fake-db:2");
  });

  it("deletes the jobs of a restore whose procedure fails, their logs read first, and keeps the copy", async () => {
    const { platform, options } = await world(0);
    platform.beforePart = (kind) => {
      if (kind === "start-database") throw new Error("The platform failed the start.");
    };
    const error = await restore(options).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RestoreFailedError);
    expect((error as Error).message).toContain("its jobs were deleted (finished)");
    expect(platform.jobs.size).toBe(0);
    expect((error as RestoreFailedError).logs.map((logs) => logs.task)).toContain("fetch");
    platform.beforePart = undefined;
    expect(await options.session.readDatabase({ name: `pitrus-restore-${String(options.id)}` as never })).toBeDefined();
  });
});

describe("the tool", HEAVY, () => {
  const folders: string[] = [];
  afterEach(async () => {
    await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
  });

  /** A fake engine whose last task prints the main password and a chain key, as a careless task might. */
  class CarelessEngine extends FakeEngine {
    constructor(readonly printed: string) {
      super({ versions: ["1"] });
    }

    override restore(request: RestoreRequest): RestorePlan {
      const plan = super.restore(request);
      return {
        ...plan,
        phases: plan.phases.map((phase) => ({
          ...phase,
          tasks: phase.tasks.map((task) => ({
            ...task,
            script: `${task.script}\necho '${this.printed} ${request.database.password.reveal()}'`,
          })),
        })),
      };
    }
  }

  async function run(
    extra: readonly string[] = [],
    database = "orders",
  ): Promise<{ code: number; lines: string[]; chainKey: string }> {
    const master = await ageStreamEncryption.generateKeyPair();
    const { storage, chainKeys } = await repository(master);
    const chainKey = chainKeys.get("a") ?? "";
    const engine = new CarelessEngine(chainKey);
    const key = Secret.of("member-key-of-the-test");
    const platform = new FakePlatform({
      apiKey: key,
      engine,
      agentCommand: (command) => (command === "restore-fetch" ? 0 : 127),
    });
    platform.addDatabase({ name: "orders", mainPassword: Secret.of("main-password-of-the-test") });
    const lines: string[] = [];
    const args = [
      ...["--database", database, "--repository-database", "orders-1", "--target", "2026-12-19T10:03Z"],
      ...["--id", "cli2", "--agent-image", "agent:1", ...extra],
    ];
    const code = await main(
      args,
      { ...environment(), DOKPLOY_API_KEY: key.reveal(), PITRUS_MASTER_PRIVATE_KEY: master.privateKey.reveal() },
      (line) => lines.push(line),
      () => ({ open: (apiKey) => platform.open(apiKey), storage, engine }),
    );
    return { code, lines, chainKey };
  }

  it("masks in what it prints the chain keys it opened and the main password", async () => {
    const { code, lines, chainKey } = await run();
    expect(code, lines.join("\n")).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("[secret] [secret]");
    expect(text).not.toContain(chainKey);
    expect(text).not.toContain("main-password-of-the-test");
  });

  it("creates the file of the jobs' logs before it starts, and refuses one that exists", async () => {
    const folder = await mkdtemp(join(tmpdir(), "pitrus-cli-"));
    folders.push(folder);
    const existing = join(folder, "existing.log");
    await writeFile(existing, "kept");
    const refused = await run(["--job-logs", existing]);
    expect(refused.code).toBe(2);
    expect(refused.lines.join("\n")).toContain("--job-logs");
    expect(refused.lines.join("\n")).not.toContain("step ");
    expect(await readFile(existing, "utf8")).toBe("kept");
    // A database the key does not list: nothing ran, and no empty file is left.
    const unknown = join(folder, "unknown.log");
    const absent = await run(["--job-logs", unknown], "nobody");
    expect(absent.code).toBe(2);
    await expect(stat(unknown)).rejects.toThrow();
    // A storage the settings describe wrongly: the tool says so, and leaves no file either.
    const unbuilt = join(folder, "unbuilt.log");
    const failed = await main(
      [
        ...["--database", "orders", "--repository-database", "orders-1", "--target", "2026-12-19T10:03Z"],
        ...["--id", "cli3", "--agent-image", "agent:1", "--job-logs", unbuilt],
      ],
      environment(),
      () => undefined,
      () => {
        throw new Error("The storage's prefix is empty.");
      },
    );
    expect(failed).toBe(1);
    await expect(stat(unbuilt)).rejects.toThrow();
    const fresh = join(folder, "jobs.log");
    const written = await run(["--job-logs", fresh]);
    expect(written.code).toBe(0);
    // Unmasked, for a trial that searches them, and read by their owner alone.
    expect(await readFile(fresh, "utf8")).toContain(written.chainKey);
    expect((await stat(fresh)).mode & 0o777).toBe(0o600);
  });
});
