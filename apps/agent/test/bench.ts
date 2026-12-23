// The test bench of the agent's integration tests, for one major version of PostgreSQL: a Docker network with a
// source database activated as Pitrus activates one, a container that stands for the agent image and runs the client
// tools of PostgreSQL 19, the agent itself as a process of its own, the bucket of the run under a prefix of the
// suite's, and a receiver of the agent's alerts and signs of life. Docker serves the tests only: the agent reaches it
// through `docker exec` for its tools, as it would run them as its own children.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import {
  type AddressInfo,
  connect,
  createServer as createNetServer,
  type Server as NetServer,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import {
  ageStreamEncryption,
  agentId,
  agentKey,
  type AgentId,
  certifyAgent,
  type ChainIndex,
  type DatabaseAccess,
  type DatabaseState,
  readAgentState,
  readObjectBytes,
  stateKey,
  deriveCertificationKey,
  type KeyPair,
  restoreWindow,
  type RestoreWindow,
  Secret,
  SigningKey,
  verifyRepository,
  type RepositoryReport,
} from "@pitrus/core";
import { DEFAULT_HBA_PATH, PostgresEngine } from "@pitrus/engine-postgres";
import { S3ObjectStorage } from "@pitrus/storage-s3";
import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from "testcontainers";
import { inject } from "vitest";

import { RUN_LABEL, TEST_LABEL } from "./global-setup.js";
import { POSTGRES_IMAGES, TOOLS_IMAGE } from "./images.js";

const READY = /database system is ready to accept connections/u;
const CHILD = fileURLToPath(new URL("agent.child.ts", import.meta.url));

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits until a condition holds, or fails naming it. */
export async function eventually(
  condition: () => Promise<boolean>,
  what: string,
  timeoutMs = 120_000,
  everyMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

function randomPassword(): Secret {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  return Secret.of(Array.from(randomBytes(24), (byte) => alphabet[byte % alphabet.length]).join(""));
}

function labels(): Record<string, string> {
  return { [TEST_LABEL]: "agent", [RUN_LABEL]: inject("pitrusTestRun") };
}

/** What the agent sent to its alert and sign-of-life addresses. */
interface Received {
  readonly alerts: { readonly kind: string; readonly database?: string }[];
  heartbeats: number;
}

/** A receiver of the agent's calls on the loopback, at addresses that hold a random part, as a secret's would. */
class Receiver {
  readonly received: Received = { alerts: [], heartbeats: 0 };
  readonly token = randomBytes(16).toString("hex");
  readonly #server: Server;

  private constructor(server: Server) {
    this.#server = server;
  }

  static async start(): Promise<Receiver> {
    const holder: { receiver?: Receiver } = {};
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const receiver = holder.receiver;
        if (receiver !== undefined && request.url === `/alert/${receiver.token}`) {
          receiver.received.alerts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as { kind: string });
        } else if (receiver !== undefined && request.url === `/ping/${receiver.token}`) {
          receiver.received.heartbeats++;
        }
        response.writeHead(204).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const receiver = new Receiver(server);
    holder.receiver = receiver;
    return receiver;
  }

  url(kind: "alert" | "ping"): string {
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("The receiver does not listen.");
    return `http://127.0.0.1:${String(address.port)}/${kind}/${this.token}`;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.#server.close(resolve));
  }
}

/** A relay between the agent and the bucket, which a test closes as a storage that does not answer. */
class StorageGate {
  #blocked = false;
  readonly #sockets = new Set<Socket>();

  private constructor(
    readonly server: NetServer,
    readonly endpoint: string,
  ) {}

  static async start(target: string): Promise<StorageGate> {
    const url = new URL(target);
    const port = Number(url.port === "" ? (url.protocol === "https:" ? 443 : 80) : url.port);
    const holder: { gate?: StorageGate } = {};
    const server = createNetServer((socket) => {
      const gate = holder.gate;
      if (gate === undefined || gate.#blocked) {
        socket.destroy();
        return;
      }
      const upstream = connect(port, url.hostname);
      const drop = (): void => {
        socket.destroy();
        upstream.destroy();
        gate.#sockets.delete(socket);
        gate.#sockets.delete(upstream);
      };
      gate.#sockets.add(socket);
      gate.#sockets.add(upstream);
      for (const side of [socket, upstream]) side.on("error", drop).on("close", drop);
      socket.pipe(upstream).pipe(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port: listening } = server.address() as AddressInfo;
    const gate = new StorageGate(server, `${url.protocol}//127.0.0.1:${String(listening)}`);
    holder.gate = gate;
    return gate;
  }

  /** Cuts every connection, and refuses the next ones. */
  block(): void {
    this.#blocked = true;
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
  }

  open(): void {
    this.#blocked = false;
  }

  async stop(): Promise<void> {
    this.block();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

/** The agent's own process, which a test starts, stops, and kills. */
class AgentProcess {
  readonly exited: Promise<number | null>;

  constructor(
    readonly child: ChildProcess,
    lines: string[],
  ) {
    for (const stream of [child.stdout, child.stderr]) {
      if (stream === null) continue;
      createInterface({ input: stream }).on("line", (line) => lines.push(line));
    }
    this.exited = new Promise((resolve) => {
      child.on("exit", (code) => {
        resolve(code);
      });
    });
  }
}

/** One major version on its own network: the source database, the tools of the agent, the agent and its bucket. */
export class Bench {
  readonly containers: StartedTestContainer[] = [];
  readonly mainPassword = randomPassword();
  readonly replicationPassword = randomPassword();
  readonly signingKey = SigningKey.generate();
  readonly agent: AgentId;
  /** Every line the agent wrote, which the tests search for secrets. */
  readonly lines: string[] = [];
  /** What PostgreSQL's tools and the databases wrote, kept for a failure's report. */
  readonly databaseLog: string[] = [];
  readonly engine = new PostgresEngine();
  source: StartedTestContainer | undefined;
  #process: AgentProcess | undefined;
  /** The named volume of the source's data, for a minor upgrade that keeps it; created by the start that asks. */
  #dataVolume: string | undefined;

  private constructor(
    readonly major: number,
    readonly network: string,
    readonly dataPath: string,
    readonly tools: StartedTestContainer,
    readonly master: KeyPair,
    readonly storage: S3ObjectStorage,
    readonly prefix: string,
    readonly receiver: Receiver,
    /** The agent reaches the bucket through it; the bench's own reads do not. */
    readonly gate: StorageGate,
  ) {
    this.agent = agentId(`agent-${String(major)}`);
  }

  static async start(major: number): Promise<Bench> {
    const client = await getContainerRuntimeClient();
    const network = `pitrus-test-agent-${String(major)}-${randomBytes(4).toString("hex")}`;
    await client.container.dockerode.createNetwork({ Name: network, Labels: labels() });
    // The agent's volume, mounted at the same path in the tools' container, where pg_receivewal writes the spool.
    const dataPath = await realpath(await mkdtemp(join(tmpdir(), "pitrus-test-agent-")));
    const tools = await new GenericContainer(TOOLS_IMAGE)
      .withEntrypoint(["sleep", "infinity"])
      .withLabels(labels())
      .withNetworkMode(network)
      .withBindMounts([{ source: dataPath, target: dataPath }])
      .start();
    const shared = inject("pitrusTestBucket");
    const prefix = `run-${randomBytes(4).toString("hex")}/postgres-${String(major)}/`;
    const storage = new S3ObjectStorage({
      endpoint: shared.endpoint,
      region: shared.region,
      bucket: shared.bucket,
      prefix,
      accessKey: Secret.of(shared.accessKey),
      secretKey: Secret.of(shared.secretKey),
      pathStyle: true,
    });
    const master = await ageStreamEncryption.generateKeyPair();
    const gate = await StorageGate.start(shared.endpoint);
    const bench = new Bench(major, network, dataPath, tools, master, storage, prefix, await Receiver.start(), gate);
    bench.containers.push(tools);
    await storage.put(
      agentKey(bench.agent),
      certifyAgent(
        { agent: bench.agent, signingKey: bench.signingKey.verifyingKey, issued: new Date() },
        deriveCertificationKey(master.privateKey),
      ),
    );
    return bench;
  }

  /** The source database through the agent's account, as the agent reaches it. */
  get access(): DatabaseAccess {
    return { host: "source", port: 5432, account: "pitrus", password: this.replicationPassword };
  }

  /** Every known secret of the test, which no line of the agent's may show. */
  get secrets(): string[] {
    const bucket = inject("pitrusTestBucket");
    return [
      this.mainPassword.reveal(),
      this.replicationPassword.reveal(),
      bucket.secretKey,
      bucket.accessKey,
      this.signingKey.toText().reveal(),
      this.master.privateKey.reveal(),
      this.receiver.token,
    ];
  }

  /**
   * Starts the source database, activated as the engine asks, with the test's settings after activation's: on the image
   * of its major version or the one given, its data in the container or, with `keepData`, in a named volume that a
   * later start with `keepData` finds again.
   */
  async startSource(
    settings: readonly string[] = [],
    major = this.major,
    { image: given, keepData = false }: { readonly image?: string; readonly keepData?: boolean } = {},
  ): Promise<StartedTestContainer> {
    const version = String(major);
    const activation = this.engine.activation({
      version,
      main: { ...this.access, account: "app", password: this.mainPassword },
      replication: { account: "pitrus", password: this.replicationPassword },
    });
    const rendered = this.engine.renderSettings(activation.settings, "arguments");
    if (rendered.channel !== "arguments") throw new Error("Arguments expected.");
    const rule = activation.files.find((file) => file.path === DEFAULT_HBA_PATH);
    if (rule === undefined || typeof rule.content !== "string") throw new Error("No access rule.");
    const image = given ?? POSTGRES_IMAGES[major];
    if (image === undefined) throw new Error(`No image for PostgreSQL ${version}.`);
    // A volume that holds a database already: the entry point starts the server once, without initializing it.
    let initialized = false;
    if (keepData && this.#dataVolume === undefined) {
      const client = await getContainerRuntimeClient();
      const name = `${this.network}-data`;
      await client.container.dockerode.createVolume({ Name: name, Labels: labels() });
      this.#dataVolume = name;
    } else if (keepData) {
      initialized = true;
    }
    let container = new GenericContainer(image);
    if (keepData && this.#dataVolume !== undefined) {
      container = container.withBindMounts([{ source: this.#dataVolume, target: "/var/lib/postgresql/data" }]);
    }
    const source = await container
      .withLabels(labels())
      .withNetworkMode(this.network)
      .withNetworkAliases("source")
      .withEnvironment({ POSTGRES_USER: "app", POSTGRES_DB: "app", POSTGRES_PASSWORD: this.mainPassword.reveal() })
      .withCommand(["postgres", ...rendered.arguments, ...settings])
      .withCopyContentToContainer([{ content: rule.content, target: DEFAULT_HBA_PATH, mode: 0o644 }])
      .withLogConsumer((stream) => {
        stream.on("data", (chunk: Buffer | string) => this.databaseLog.push(chunk.toString()));
      })
      .withWaitStrategy(Wait.forLogMessage(READY, initialized ? 1 : 2))
      .withStartupTimeout(300_000)
      .start();
    this.containers.push(source);
    this.source = source;
    // The replication role activation's tasks would create.
    for (const task of activation.tasks) {
      const env = Object.fromEntries(
        task.variables.map(({ name, value }) => [name, value instanceof Secret ? value.reveal() : value]),
      );
      const runner = task.image === "agent" ? this.tools : source;
      const result = await runner.exec(["sh", "-c", task.script], { env });
      if (result.exitCode !== 0) throw new Error(`The task ${task.name} failed:\n${result.output}`);
    }
    return source;
  }

  /**
   * Replaces the source by a new database of a major version at the same address, as after a major upgrade by dump and
   * restore: a new system, activated again. The old one stops first, by the stop signal of its image (SIGINT for the
   * official one: a fast shutdown).
   */
  async replaceSource(major: number, settings: readonly string[] = []): Promise<void> {
    const old = this.source;
    this.source = undefined;
    if (old !== undefined) {
      await old.stop({ timeout: 30_000 });
      this.containers.splice(this.containers.indexOf(old), 1);
    }
    await this.startSource(settings, major);
  }

  /**
   * Upgrades the source to another release of its major version on the same data volume, as a minor upgrade does: the
   * old server stops by the stop signal of its image (SIGINT for the official one: a fast shutdown, which still ends
   * with a checkpoint), and the image of the major version starts on its data.
   */
  async upgradeSource(settings: readonly string[] = []): Promise<void> {
    if (this.#dataVolume === undefined) throw new Error("The source keeps no data volume to upgrade.");
    const old = this.source;
    this.source = undefined;
    if (old !== undefined) {
      await old.stop({ timeout: 30_000 });
      this.containers.splice(this.containers.indexOf(old), 1);
    }
    await this.startSource(settings, this.major, { keepData: true });
  }

  /** Runs SQL in the source database as its main user, over its local socket, and returns the output. */
  async sql(sql: string): Promise<string> {
    if (this.source === undefined) throw new Error("No source database.");
    const result = await this.source.exec([
      "psql",
      "-X",
      "-q",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "app",
      "-d",
      "app",
      "-c",
      sql,
    ]);
    if (result.exitCode !== 0) throw new Error(`SQL failed (${sql}):\n${result.output}`);
    return result.output.trim();
  }

  /** Writes rows, and returns the server's time of the last commit. */
  async write(rows = 1): Promise<Date> {
    let last = new Date(0);
    for (let i = 0; i < rows; i++) {
      const at = await this.sql(
        "INSERT INTO rows (at) VALUES (clock_timestamp()) RETURNING (extract(epoch FROM at) * 1000)::bigint",
      );
      last = new Date(Number(at.split("\n").at(-1)));
    }
    return last;
  }

  /** Writes rows, and returns the position of the log just past their last commit. */
  async writtenTo(rows = 1): Promise<bigint> {
    await this.write(rows);
    const [high, low] = (await this.sql("SELECT pg_current_wal_insert_lsn()")).split("/");
    return (BigInt(`0x${high ?? "0"}`) << 32n) + BigInt(`0x${low ?? "0"}`);
  }

  /** Whether the agent's slot exists, and its state. */
  async slot(): Promise<string> {
    return this.sql(
      "SELECT coalesce((SELECT wal_status FROM pg_replication_slots WHERE slot_name = 'pitrus'), 'none')",
    );
  }

  /** Stops the source database's container, as the platform stops a service; `resumeSource` starts it again. */
  async stopSource(): Promise<void> {
    if (this.source === undefined) throw new Error("No source database.");
    const client = await getContainerRuntimeClient();
    await client.container.dockerode.getContainer(this.source.getId()).stop({ t: 30 });
  }

  /** Starts the source database's container again, and waits until it answers. */
  async resumeSource(): Promise<void> {
    if (this.source === undefined) throw new Error("No source database.");
    const client = await getContainerRuntimeClient();
    await client.container.dockerode.getContainer(this.source.getId()).start();
    await this.waitReady();
  }

  /** Restarts the source database and waits until it answers. */
  async restartSource(): Promise<void> {
    if (this.source === undefined) throw new Error("No source database.");
    const client = await getContainerRuntimeClient();
    await client.container.dockerode.getContainer(this.source.getId()).restart({ t: 30 });
    await this.waitReady();
  }

  async waitReady(): Promise<void> {
    await eventually(
      async () => {
        const result = await this.source?.exec(["pg_isready", "-q", "-U", "app", "-d", "app"]);
        return result?.exitCode === 0;
      },
      "the database to answer",
      60_000,
      200,
    );
  }

  /** The settings of the agent, in its environment. */
  environment(abandoned = false): Record<string, string> {
    const bucket = inject("pitrusTestBucket");
    return {
      PITRUS_AGENT_SETTINGS_VERSION: "1",
      PITRUS_AGENT_ID: this.agent,
      PITRUS_AGENT_SIGNING_KEY: this.signingKey.toText().reveal(),
      PITRUS_MASTER_PUBLIC_KEY: this.master.publicKey,
      PITRUS_DATA_PATH: this.dataPath,
      PITRUS_S3_ENDPOINT: this.gate.endpoint,
      PITRUS_S3_REGION: bucket.region,
      PITRUS_S3_BUCKET: bucket.bucket,
      PITRUS_S3_PREFIX: this.prefix,
      PITRUS_S3_ACCESS_KEY: bucket.accessKey,
      PITRUS_S3_SECRET_KEY: bucket.secretKey,
      PITRUS_HEARTBEAT_URL: this.receiver.url("ping"),
      PITRUS_ALERT_URL: this.receiver.url("alert"),
      PITRUS_DATABASES: JSON.stringify([
        { id: "db-1", name: "Shop", engine: "postgresql", host: "source", port: 5432, account: "pitrus", abandoned },
      ]),
      PITRUS_DATABASE_PASSWORD_DB_1: this.replicationPassword.reveal(),
      // The delays of the monitoring, shortened as a trial does, through the settings (docs/adr/0031).
      PITRUS_DELAY_STATE_EVERY: "5s",
      PITRUS_DELAY_FAILURE_ALERT: "90s",
      PITRUS_DELAY_STARTUP_GRACE: "90s",
    };
  }

  /** Starts the agent's process. */
  startAgent(abandoned = false, test: Readonly<Record<string, string>> = {}): void {
    if (this.#process !== undefined) throw new Error("The agent runs already.");
    const child = spawn(process.execPath, [CHILD], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/",
        PITRUS_TEST_TOOLS_CONTAINER: this.tools.getId(),
        ...this.environment(abandoned),
        ...test,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#process = new AgentProcess(child, this.lines);
  }

  /** Kills the agent's process with SIGKILL: nothing of it runs on. */
  async killAgent(): Promise<void> {
    const running = this.#process;
    if (running === undefined) return;
    this.#process = undefined;
    running.child.kill("SIGKILL");
    await running.exited;
    // Its pg_receivewal stops once its input closes: wait until the slot is free.
    await eventually(
      async () =>
        (await this.sql("SELECT count(*) FROM pg_replication_slots WHERE slot_name = 'pitrus' AND active")) === "0",
      "the slot to be free",
      60_000,
    );
  }

  /** Stops the agent as the platform does, with SIGTERM, and waits until it exits. */
  async stopAgent(): Promise<number | null> {
    const running = this.#process;
    if (running === undefined) return null;
    this.#process = undefined;
    running.child.kill("SIGTERM");
    return running.exited;
  }

  /**
   * Stops the agent with SIGTERM and kills it once `graceMs` passes, as Docker does after the stop grace period of the
   * agent's service: its exit code, or `"killed"` when it had not exited by then.
   */
  async stopAgentWithin(graceMs: number): Promise<number | null | "killed"> {
    const running = this.#process;
    if (running === undefined) return null;
    this.#process = undefined;
    running.child.kill("SIGTERM");
    const exited = await Promise.race([running.exited, sleep(graceMs).then(() => "late" as const)]);
    if (exited !== "late") return exited;
    running.child.kill("SIGKILL");
    await running.exited;
    return "killed";
  }

  /** What the agent's state, as stored in the bucket, says of the database. */
  async state(): Promise<DatabaseState | undefined> {
    const bytes = await readObjectBytes(this.storage, stateKey(this.agent), 1 << 20);
    if (bytes === undefined) return undefined;
    return readAgentState(bytes, this.signingKey.verifyingKey, this.agent).databases.find(
      (database) => database.database === "db-1",
    );
  }

  async verify(): Promise<RepositoryReport> {
    return verifyRepository(this.storage, {
      certificationKey: deriveCertificationKey(this.master.privateKey).verifyingKey,
      master: { key: this.master.privateKey, encryption: ageStreamEncryption },
    });
  }

  async chains(): Promise<readonly ChainIndex[]> {
    return (await this.verify()).agents.flatMap((agent) => agent.chains);
  }

  async window(): Promise<RestoreWindow> {
    return restoreWindow(await this.chains(), { engine: this.engine, now: new Date(Date.now() + 1000) });
  }

  /** Waits until the restore window reaches a change. */
  async restorable(change: Date, timeoutMs = 120_000): Promise<RestoreWindow> {
    let window: RestoreWindow | undefined;
    await eventually(
      async () => {
        window = await this.window();
        const last = window.ranges.at(-1);
        return last !== undefined && last.end.getTime() >= change.getTime() - 1;
      },
      `the window to reach ${change.toISOString()}`,
      timeoutMs,
      1000,
    );
    if (window === undefined) throw new Error("No window.");
    return window;
  }

  /** The files of the agent's spool, with their sizes: what pg_receivewal wrote and the capture did not give yet. */
  async spool(): Promise<Record<string, number>> {
    const folder = join(this.dataPath, "databases", "db-1", "spool");
    const files: Record<string, number> = {};
    for (const name of await readdir(folder).catch(() => [])) {
      const info = await stat(join(folder, name)).catch(() => undefined);
      if (info?.isFile() === true) files[name] = info.size;
    }
    return files;
  }

  /** Where the agent's slot holds the log from. */
  async slotStart(): Promise<string> {
    return this.sql("SELECT restart_lsn FROM pg_replication_slots WHERE slot_name = 'pitrus'");
  }

  /** Stops the agent and every container, removes the network, the agent's folder and the suite's objects. */
  async stop(): Promise<void> {
    const running = this.#process;
    this.#process = undefined;
    running?.child.kill("SIGKILL");
    await running?.exited;
    await this.receiver.stop();
    await this.gate.stop();
    for (const container of this.containers.reverse()) {
      await container.stop({ remove: true, removeVolumes: true }).catch(() => undefined);
    }
    const client = await getContainerRuntimeClient();
    await client.container.dockerode
      .getNetwork(this.network)
      .remove()
      .catch(() => undefined);
    if (this.#dataVolume !== undefined) {
      await client.container.dockerode
        .getVolume(this.#dataVolume)
        .remove()
        .catch(() => undefined);
    }
    await rm(this.dataPath, { recursive: true, force: true }).catch(() => undefined);
    for await (const key of this.storage.list("")) await this.storage.delete(key).catch(() => undefined);
  }
}
