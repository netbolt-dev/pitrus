// The test bench of the integration tests: for one major version, a Docker network with a source database activated
// as Pitrus activates one, a container that stands for the agent and runs the client tools of PostgreSQL 19, and the
// job tasks run in containers of their image, as a platform would run them. Docker serves the tests only: the engine
// itself never reaches it.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import {
  type CopyContext,
  type DatabaseAccess,
  type DatabaseAccount,
  type JobTask,
  type RenderedSettings,
  Secret,
} from "@pitrus/core";
import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from "testcontainers";
import { inject } from "vitest";

import { DEFAULT_HBA_PATH, PostgresEngine, type RunningTool, type ToolRunner } from "../src/index.js";
import { TextTail } from "../src/tools.js";
import { AGENT_IMAGE, POSTGRES_IMAGES } from "./images.js";

/** The label of everything the tests start, and the one of the run that started it, which its teardown sweeps. */
export const TEST_LABEL = "pitrus.test";
export const RUN_LABEL = "pitrus.test.run";
/** The prefix of the networks, volumes and folders the tests create. */
export const RESOURCE_PREFIX = "pitrus-test-";

declare module "vitest" {
  export interface ProvidedContext {
    /** The identifier of a run of the integration tests, given by the global setup. */
    pitrusTestRun: string;
  }
}

/** The labels of what this run starts. */
export function labels(): Record<string, string> {
  return { [TEST_LABEL]: "engine-postgres", [RUN_LABEL]: inject("pitrusTestRun") };
}

const READY = /database system is ready to accept connections/u;

/** A password of 24 letters and digits. */
export function randomPassword(): Secret {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  return Secret.of(Array.from(randomBytes(24), (byte) => alphabet[byte % alphabet.length]).join(""));
}

function randomSuffix(): string {
  return randomBytes(4).toString("hex");
}

/** A new temporary folder, by its real path: Docker on macOS mounts /private/var, not its /var link. */
export async function temporaryFolder(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), `${RESOURCE_PREFIX}${prefix}`)));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The user the tools run as: the one running the tests, so that what pg_receivewal writes into the spool, mounted from
 * the host, is theirs to read. As root, it would write files of mode 0600 that a runner of the CI cannot read. With
 * PGUSER given, the client tools need no entry of theirs in the container's /etc/passwd.
 */
const user = `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`;

/**
 * Runs a tool in the agent's container through `docker exec`. The variables travel in the environment of the docker
 * command, by name (`-e NAME`), never on its command line. A wrapper inside the container sends SIGTERM to the tool
 * once the standard input closes, since stopping `docker exec` stops nothing inside.
 */
export function dockerExecTools(container: string, log: string[]): ToolRunner {
  // A shell without job control gives its background jobs /dev/null as input: the watcher reads a copy, fd 3.
  const wrapper = [
    "exec 3<&0",
    '"$@" </dev/null 3<&- &',
    "pid=$!",
    '( cat <&3 >/dev/null; kill -TERM "$pid" 2>/dev/null ) &',
    "watcher=$!",
    "code=0",
    'wait "$pid" || code=$?',
    'kill "$watcher" 2>/dev/null || true',
    'exit "$code"',
  ].join("\n");
  return (tool, args, environment): RunningTool => {
    const names = Object.keys(environment).flatMap((name) => ["-e", name]);
    const child = spawn(
      "docker",
      ["exec", "-i", "--user", user, ...names, container, "sh", "-c", wrapper, "pitrus-tool", tool, ...args],
      {
        env: { ...process.env, ...environment },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const stderr = new TextTail();
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr.append(chunk);
      log.push(chunk);
    });
    const exit = new Promise<{ code: number | undefined; stderr: string }>((resolve) => {
      child.on("close", (code) => {
        resolve({ code: code ?? undefined, stderr: stderr.text });
      });
    });
    return {
      stdout: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      exit,
      interrupt() {
        child.stdin.end();
      },
    };
  };
}

/** Where the data volume is mounted in a database container of a major version, as the official image declares. */
export function dataMountPath(major: number): string {
  return major >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data";
}

/** What a task left: its exit code and its output. */
export interface TaskResult {
  readonly code: number;
  readonly output: string;
}

/** The settings a source database is started with, besides those of activation. */
const TEST_SETTINGS = [
  // The commit time of each row, to know which rows a restore to a target must hold.
  "-c",
  "track_commit_timestamp=on",
  // No transaction of autovacuum after the writer stops: the test of a quiet log stays deterministic.
  "-c",
  "autovacuum=off",
];

/** A database image other than the official Debian one of a version, and what its server needs to start. */
export interface BenchImage {
  readonly reference: string;
  /** The platform the image runs as, when it has no variant for the machine's own. */
  readonly platform?: string;
  /**
   * Libraries the server must preload for what the image holds, which the start-up of the source names before
   * pg_stat_statements: a setting passed at start-up beats the configuration file the image's start wrote.
   */
  readonly preload?: readonly string[];
  /** Variables every database container of the image starts with, besides those of its account. */
  readonly environment?: Readonly<Record<string, string>>;
}

/** One major version on its own network: a source database, the agent, and the jobs. */
export class Bench {
  readonly containers: StartedTestContainer[] = [];
  readonly volumes: string[] = [];
  readonly folders: string[] = [];
  readonly mainPassword = randomPassword();
  readonly replication: DatabaseAccount = { account: "pitrus", password: randomPassword() };

  private constructor(
    /** Everything the tools, the tasks and the databases wrote, which the tests search for secrets. */
    readonly log: string[],
    readonly major: number,
    /** The image of the databases: the official Debian one of the version, unless a test names another. */
    readonly image: string,
    /** The platform the database image runs as, when it has no variant for the machine's own. */
    readonly platform: string | undefined,
    /** Libraries the database image's server must preload, before pg_stat_statements. */
    readonly preload: readonly string[],
    /** Variables every database container starts with, besides those of its account. */
    readonly imageEnvironment: Readonly<Record<string, string>>,
    readonly network: string,
    readonly spool: string,
    readonly agent: StartedTestContainer,
    readonly engine: PostgresEngine,
  ) {}

  /**
   * Starts the network and the agent of a major version, for databases of its official Debian image or of the image
   * given.
   */
  static async start(major: number, image?: BenchImage): Promise<Bench> {
    const reference = image?.reference ?? POSTGRES_IMAGES[major];
    if (reference === undefined) throw new Error(`No image for PostgreSQL ${String(major)}.`);
    const client = await getContainerRuntimeClient();
    const network = `${RESOURCE_PREFIX}${String(major)}-${randomSuffix()}`;
    await client.container.dockerode.createNetwork({ Name: network, Labels: labels() });
    const spool = await temporaryFolder(`spool-${String(major)}-`);
    const agent = await new GenericContainer(AGENT_IMAGE)
      .withEntrypoint(["sleep", "infinity"])
      .withLabels(labels())
      .withNetworkMode(network)
      .withBindMounts([{ source: spool, target: spool }])
      .start();
    const log: string[] = [];
    const engine = new PostgresEngine({
      spoolPath: spool,
      tools: dockerExecTools(agent.getId(), log),
      checkpoint: "fast",
      pollIntervalMs: 200,
      partialIntervalMs: 1000,
      probeIntervalMs: 1000,
      refreshIntervalMs: 2000,
      recoveryWaitSeconds: 300,
    });
    const bench = new Bench(
      log,
      major,
      reference,
      image?.platform,
      image?.preload ?? [],
      image?.environment ?? {},
      network,
      spool,
      agent,
      engine,
    );
    bench.containers.push(agent);
    bench.folders.push(spool);
    return bench;
  }

  get version(): string {
    return String(this.major);
  }

  /** The source database through its main account, from the network. */
  get main(): DatabaseAccess {
    return { host: "source", port: 5432, account: "app", password: this.mainPassword };
  }

  /** The source database through the replication account, as the agent reaches it. */
  get agentAccess(): DatabaseAccess {
    return { ...this.main, account: this.replication.account, password: this.replication.password };
  }

  /** The command a database of this bench starts with: activation's settings and the test's. */
  get command(): string[] {
    return ["postgres", ...this.activationArguments, ...TEST_SETTINGS];
  }

  /** The arguments of activation's settings. */
  get activationArguments(): readonly string[] {
    const activation = this.engine.activation({
      version: this.version,
      main: this.main,
      replication: this.replication,
    });
    const rendered = this.engine.renderSettings(activation.settings, "arguments");
    if (rendered.channel !== "arguments") throw new Error("Arguments expected.");
    return rendered.arguments;
  }

  /** The libraries the source preloads, as its start-up names them: those of the image, then pg_stat_statements. */
  get preloadLibraries(): string {
    return [...this.preload, "pg_stat_statements"].join(",");
  }

  /** What the start-up of a copy of the source depends on besides it: the image and where the volume is mounted. */
  get copyContext(): CopyContext {
    return { image: this.image, dataPath: dataMountPath(this.major) };
  }

  /**
   * The start-up of the source as a platform reports it: a command of its own, which runs the image's entry point
   * with an archive_command that would run in a restored copy started with it as it is, then the arguments; and an
   * environment that moves the data directory into a folder of the volume, and sets a variable of the dynamic loader
   * (empty: it loads nothing), which a copy loses.
   */
  get sourceStartup(): RenderedSettings {
    return {
      channel: "arguments",
      command: [
        "docker-entrypoint.sh",
        "postgres",
        "-c",
        "archive_command=mkdir -p /tmp/pitrus-archive && touch /tmp/pitrus-archive/argument-%f",
        "-c",
        `shared_preload_libraries=${this.preloadLibraries}`,
        "-c",
        "ssl_passphrase_command=echo from-start-up",
      ],
      arguments: [...this.activationArguments, ...TEST_SETTINGS],
      environment: [
        { name: "PGDATA", value: Secret.of(`${dataMountPath(this.major)}/pitrus-data`) },
        { name: "LD_PRELOAD", value: Secret.of("") },
      ],
    };
  }

  /** The access rule activation mounts. */
  get accessRule(): string {
    const activation = this.engine.activation({
      version: this.version,
      main: this.main,
      replication: this.replication,
    });
    const file = activation.files.find((candidate) => candidate.path === DEFAULT_HBA_PATH);
    if (file === undefined || typeof file.content !== "string") throw new Error("No access rule.");
    return file.content;
  }

  /**
   * Starts a database container of this bench's version under a network alias, on a fresh or a given volume, with
   * settings of the test's after those of activation, or with the start-up given.
   */
  async startDatabase(
    alias: string,
    volume?: string,
    settings: readonly string[] = [],
    startup?: RenderedSettings,
  ): Promise<StartedTestContainer> {
    let container = this.databaseImage()
      .withLabels(labels())
      .withNetworkMode(this.network)
      .withNetworkAliases(alias)
      .withEnvironment({
        ...this.imageEnvironment,
        POSTGRES_USER: "app",
        POSTGRES_DB: "app",
        POSTGRES_PASSWORD: this.mainPassword.reveal(),
      });
    if (startup === undefined) {
      container = container.withCommand([...this.command, ...settings]);
    } else {
      // As a platform runs it: its own command in place of the image's entry point, then the arguments.
      if (startup.channel !== "arguments" || settings.length > 0) throw new Error("Arguments alone expected.");
      if (startup.command !== undefined) container = container.withEntrypoint([...startup.command]);
      container = container.withCommand([...startup.arguments]);
      container = container.withEnvironment(
        Object.fromEntries((startup.environment ?? []).map((variable) => [variable.name, variable.value.reveal()])),
      );
    }
    container = container
      .withCopyContentToContainer([{ content: this.accessRule, target: DEFAULT_HBA_PATH, mode: 0o644 }])
      .withLogConsumer((stream) => {
        stream.on("data", (chunk: Buffer | string) => this.log.push(chunk.toString()));
      })
      .withStartupTimeout(300_000);
    if (volume === undefined) {
      container = container.withWaitStrategy(Wait.forLogMessage(READY, 2));
    } else {
      container = container
        .withBindMounts([{ source: volume, target: dataMountPath(this.major) }])
        .withWaitStrategy(Wait.forLogMessage(READY));
    }
    const started = await container.start();
    this.containers.push(started);
    return started;
  }

  /** A container of the database image, on its platform. */
  private databaseImage(): GenericContainer {
    const container = new GenericContainer(this.image);
    return this.platform === undefined ? container : container.withPlatform(this.platform);
  }

  /** A new named volume for a restored database, removed with the bench. */
  async newVolume(name: string): Promise<string> {
    const volume = `${RESOURCE_PREFIX}${this.version}-${name}-${randomSuffix()}`;
    const client = await getContainerRuntimeClient();
    await client.container.dockerode.createVolume({ Name: volume, Labels: labels() });
    this.volumes.push(volume);
    return volume;
  }

  /** A new folder for the work volume of a job, removed with the bench. */
  async newWorkFolder(name: string): Promise<string> {
    const folder = await temporaryFolder(`work-${this.version}-${name}-`);
    this.folders.push(folder);
    return folder;
  }

  /**
   * Runs a job task in a container of its image, as a platform would: on the bench's network if it asks for it, with
   * the data volume and the work volume mounted where it says.
   */
  async runTask(task: JobTask, volume?: string): Promise<TaskResult> {
    const binds: { source: string; target: string }[] = [];
    if (task.dataVolumePath !== undefined) {
      if (volume === undefined) throw new Error(`The task ${task.name} needs a data volume.`);
      binds.push({ source: volume, target: task.dataVolumePath });
    }
    if (task.workPath !== undefined) {
      binds.push({ source: task.workPath, target: task.workPath });
    }
    let container = (task.image === "agent" ? new GenericContainer(AGENT_IMAGE) : this.databaseImage())
      .withEntrypoint(["sleep", "infinity"])
      .withLabels(labels());
    if (task.network) container = container.withNetworkMode(this.network);
    if (binds.length > 0) container = container.withBindMounts(binds);
    const files = task.files ?? [];
    if (files.length > 0) {
      // Read-only for the task, as a platform mounts them.
      container = container.withCopyContentToContainer(
        files.map((file) => ({ content: file.content, target: file.path, mode: 0o444 })),
      );
    }
    const started = await container.start();
    try {
      const env = Object.fromEntries(
        task.variables.map(({ name, value }) => [name, value instanceof Secret ? value.reveal() : value]),
      );
      const result = await started.exec(["sh", "-c", task.script], { env });
      this.log.push(result.output);
      return { code: result.exitCode, output: result.output };
    } finally {
      await started.stop();
    }
  }

  /** Runs a task and fails with its output unless it exits with 0. */
  async runTaskOrFail(task: JobTask, volume?: string): Promise<string> {
    const result = await this.runTask(task, volume);
    if (result.code !== 0) {
      throw new Error(`The task ${task.name} exited with ${String(result.code)}:\n${result.output}`);
    }
    return result.output;
  }

  /** Runs SQL in a database container, as the main user over its local socket, and returns its output. */
  async sql(container: StartedTestContainer, sql: string, options?: string, database = "app"): Promise<string> {
    const result = await container.exec(
      ["psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-U", "app", "-d", database, "-c", sql],
      options === undefined ? {} : { env: { PGOPTIONS: options } },
    );
    if (result.exitCode !== 0) {
      throw new Error(`SQL failed (${sql}):\n${result.output}`);
    }
    return result.output.trim();
  }

  /** The database's own clock, in UTC: a mark from which to read its log. */
  async clock(container: StartedTestContainer): Promise<string> {
    return this.sql(container, `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  }

  /**
   * What a database container wrote to its log since a mark of its clock, as Docker kept it: the bench's own copy of
   * the log may lag behind.
   */
  logSince(container: StartedTestContainer, mark: string): string {
    const result = spawnSync("docker", ["logs", "--since", mark, container.getId()], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`docker logs failed: ${result.stderr}`);
    return result.stdout + result.stderr;
  }

  /**
   * Restarts a database container and waits until it answers. Testcontainers' own restart waits again for its start
   * strategy, which counts log lines a restart does not write twice.
   */
  async restart(container: StartedTestContainer): Promise<void> {
    const client = await getContainerRuntimeClient();
    await client.container.dockerode.getContainer(container.getId()).restart({ t: 30 });
    await this.waitReady(container);
  }

  /**
   * Stops a database container with a smart shutdown, which waits for the sessions to end, as an image without
   * STOPSIGNAL SIGINT gets: true when it stopped within the time, then starts it again and waits until it answers.
   */
  async smartRestart(container: StartedTestContainer, timeoutMs: number): Promise<boolean> {
    const client = await getContainerRuntimeClient();
    const docker = client.container.dockerode.getContainer(container.getId());
    await docker.kill({ signal: "SIGTERM" });
    const deadline = Date.now() + timeoutMs;
    let stopped = false;
    while (Date.now() < deadline) {
      const state = await docker.inspect();
      if (!state.State.Running) {
        stopped = true;
        break;
      }
      await sleep(200);
    }
    if (!stopped) await docker.stop({ t: 30 });
    await docker.start();
    await this.waitReady(container);
    return stopped;
  }

  /** Waits until a database container answers on its local socket. */
  async waitReady(container: StartedTestContainer): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
      const result = await container.exec(["pg_isready", "-q", "-U", "app", "-d", "app"]);
      if (result.exitCode === 0) return;
      await sleep(200);
    }
    throw new Error("The database does not answer.");
  }

  /** Stops every container, and removes the network, the volumes and the folders of the bench. */
  async stop(): Promise<void> {
    const client = await getContainerRuntimeClient();
    for (const container of this.containers.reverse()) {
      await container.stop({ remove: true, removeVolumes: true }).catch(() => undefined);
    }
    for (const volume of this.volumes) {
      await client.container.dockerode
        .getVolume(volume)
        .remove()
        .catch(() => undefined);
    }
    await client.container.dockerode
      .getNetwork(this.network)
      .remove()
      .catch(() => undefined);
    // Containers run as root wrote into the folders: on Linux, only root removes what they wrote.
    if (this.folders.length > 0) {
      const cleaner = await new GenericContainer(AGENT_IMAGE)
        .withEntrypoint(["sleep", "infinity"])
        .withLabels(labels())
        .withBindMounts(this.folders.map((folder) => ({ source: folder, target: folder })))
        .start();
      await cleaner.exec([
        "sh",
        "-c",
        'for folder do find "$folder" -mindepth 1 -delete; done',
        "clean",
        ...this.folders,
      ]);
      await cleaner.stop();
    }
    for (const folder of this.folders) {
      await rm(folder, { recursive: true, force: true });
    }
  }
}
