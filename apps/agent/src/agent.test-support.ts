// An agent against the fake engine of the core and a bucket in memory, with short rhythms, for the tests.

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ageStreamEncryption,
  agentId,
  agentKey,
  type AgentState,
  certifyAgent,
  type ChainIndex,
  continueChainIndex,
  type Backup,
  type BackupBounds,
  type BackupKind,
  type DatabaseAccess,
  decryptVerifiedObject,
  deriveCertificationKey,
  findAgentState,
  type IndexedSegment,
  indexPartKey,
  type KeyPair,
  type Lineage,
  type LogCapture,
  type LogPosition,
  readChainIndex,
  readObjectBytes,
  restoreWindow,
  segmentObjects,
  unsealChainKey,
  type RestoreWindow,
  type Segment,
  SigningKey,
  verifyRepository,
  type RepositoryReport,
} from "@pitrus/core";
import { FakeEngine, type FakeEngineOptions, MemoryObjectStorage } from "@pitrus/core/testing";

import { Agent, type SupervisorTiming } from "./agent.js";
import type { AgentStorage, PutOptions } from "./database-worker.js";
import { Logger } from "./log.js";
import { readSettings, type AgentSettings } from "./settings.js";

/** Rhythms short enough for a test to see several parts, uploads and states in a second. */
export const TEST_TIMING: SupervisorTiming = {
  indexPartEvery: 30,
  currentSegmentEvery: 30,
  currentSegmentWholeEvery: 24 * 3_600_000,
  tick: 5,
  retryMin: 5,
  retryMax: 40,
  failureAlertAfter: 400,
  startupGrace: 400,
  staleUploadGrace: 50,
  staleUploadCheck: 50,
  backupCheck: 20,
  retentionCheck: 20,
  uploadConcurrency: 4,
  outboxLimit: 64,
  // The fake engine gives no segment before a change: the first backup does not wait for one.
  firstSegmentWait: 0,
  retainedLogWarning: 1024 ** 3,
  uploadLagWarning: 60 * 60_000,
  backupOverdueAfter: 86_400_000,
  stateEvery: 40,
  alertRetryMin: 50,
};

/** The secrets of the test's settings, made at each run, which no line of the log may show. */
export const DATABASE_PASSWORD = `database-password-${randomUUID()}`;
export const S3_ACCESS_KEY = `access-key-${randomUUID()}`;
export const S3_SECRET_KEY = `secret-key-${randomUUID()}`;
export const ALERT_URL = `https://alerts.invalid/hook/${randomUUID()}`;
export const HEARTBEAT_URL = `https://heartbeat.invalid/ping/${randomUUID()}`;

/**
 * The fake engine of the core, with faults an engine must not make, to check that the agent refuses them: a segment
 * of another lineage, a version of the current segment no longer than the one the capture started after.
 */
export class TestEngine extends FakeEngine {
  /** A segment of another lineage given once. */
  foreignSegment = false;
  /** A shorter version of the current segment given once, after a longer one. */
  shorterVersion = false;
  /** The ends of the segments given without change times. */
  readonly withoutChangeTimes: LogPosition[] = [];

  /** Whether a backup holds its stream open after its content, as a long backup would, until it is cancelled. */
  holdBackups = false;
  /** How many backup streams were cancelled. */
  cancelledBackups = 0;

  /** The lineage the next incremental backup says it ended in, as when the database left its lineage meanwhile. */
  incrementalEndsIn: Lineage | undefined;

  override backup(access: DatabaseAccess, kind: BackupKind, previous?: BackupBounds): Backup {
    const given = super.backup(access, kind, previous);
    const other = kind === "incremental" ? this.incrementalEndsIn : undefined;
    const inner =
      other === undefined
        ? given
        : { ...given, bounds: given.bounds.then((bounds) => ({ ...bounds, lineage: other })) };
    if (!this.holdBackups) return inner;
    const reader = inner.content.getReader();
    const content = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const { done, value } = await reader.read();
        if (!done) controller.enqueue(value);
        // Done: the stream stays open, as a backup tool still reading the database.
      },
      cancel: async (reason) => {
        this.cancelledBackups++;
        await reader.cancel(reason);
      },
    });
    return { ...inner, content };
  }

  /** Whether clearing lost log fails, as when the database does not answer. */
  clearFails = false;
  /** How many times lost log was cleared. */
  cleared = 0;
  /** Whether the reading of the log held never answers, as a database that hangs. */
  retainedLogHangs = false;

  /** How many times the agent asked whether the database answers. */
  readyAsked = 0;

  override ready(access: DatabaseAccess): Promise<boolean> {
    this.readyAsked++;
    return super.ready(access);
  }

  override async clearLostLog(access: DatabaseAccess): Promise<void> {
    if (this.clearFails) throw new Error("The database does not answer.");
    await super.clearLostLog(access);
    this.cleared++;
  }

  override retainedLog(access: DatabaseAccess): Promise<number | undefined> {
    return this.retainedLogHangs ? new Promise(() => undefined) : super.retainedLog(access);
  }

  /** Where each capture started. */
  readonly captureStarts: (LogPosition | undefined)[] = [];

  /** Whether the next captures give the lineage again from its start, whatever position they are asked to start at. */
  regiveFromStart = false;

  /** Whether each capture fails at once, though the database answers. */
  captureFails = false;

  override capture(access: DatabaseAccess, from?: LogPosition): LogCapture {
    this.captureStarts.push(from);
    if (this.captureFails) {
      // A capture that fails before its first segment.
      const failed: AsyncIterable<Segment> = {
        [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("The capture failed.")) }),
      };
      return { ...super.capture(access, from), segments: failed };
    }
    const inner = super.capture(access, this.regiveFromStart ? undefined : from);
    const fault = (name: "foreignSegment" | "shorterVersion"): boolean => {
      const given = this[name];
      this[name] = false;
      return given;
    };
    const given = this.withoutChangeTimes;
    async function* segments(): AsyncGenerator<Segment> {
      let previous: Segment | undefined;
      for await (const segment of inner.segments) {
        if (fault("foreignSegment")) {
          yield { ...segment, lineage: "elsewhere" as Lineage, content: streamOfText("foreign") };
        }
        const before = previous;
        previous = segment;
        if (segment.changes === undefined) given.push(segment.end);
        yield segment;
        if (!segment.complete && before?.name === segment.name && before.end !== segment.end) {
          if (fault("shorterVersion")) yield { ...before, content: streamOfText("shorter") };
        }
      }
    }
    return { segments: segments(), stop: () => inner.stop() };
  }
}

function streamOfText(text: string): ReadableStream<Uint8Array> {
  return new Blob([text]).stream();
}

/** A bucket in memory that can be made to fail, as a network down. */
export class TestStorage extends MemoryObjectStorage implements AgentStorage {
  failing = false;
  /** The keys whose puts fail, while set. */
  failingKeys: RegExp | undefined;
  /** What a put that fails throws. */
  failure: () => Error = () => new Error("The storage does not answer.");
  /** Whether the listings fail, as when the storage is cut off. */
  failingLists = false;
  /** The error a deletion throws, while set: a key that may only write. */
  refusedDeletes: (() => Error) | undefined;
  readonly tags = new Map<string, Readonly<Record<string, string>>>();
  /** The size each put said to expect. */
  readonly expectedBytes = new Map<string, number>();
  /** How many times each key was written: the versions a bucket that keeps them would hold. */
  readonly writes = new Map<string, number>();
  /** The keys whose deletion was asked, refused ones included. */
  readonly deletions: string[] = [];

  override async put(
    key: string,
    content: Uint8Array | ReadableStream<Uint8Array>,
    options?: PutOptions,
  ): Promise<void> {
    if (this.failing || this.failingKeys?.test(key) === true) {
      if (content instanceof ReadableStream) await content.cancel();
      throw this.failure();
    }
    if (options?.expectedBytes !== undefined) this.expectedBytes.set(key, options.expectedBytes);
    await super.put(key, content);
    this.writes.set(key, (this.writes.get(key) ?? 0) + 1);
    if (options?.tags !== undefined) this.tags.set(key, options.tags);
  }

  override delete(key: string): Promise<void> {
    this.deletions.push(key);
    if (this.refusedDeletes !== undefined) return Promise.reject(this.refusedDeletes());
    return super.delete(key);
  }

  override async *list(prefix: string): AsyncIterable<string> {
    if (this.failingLists) throw new Error("The storage does not answer.");
    yield* super.list(prefix);
  }
}

/** What the test's agent sent over HTTP. */
export interface Calls {
  readonly alerts: { readonly kind: string; readonly database?: string }[];
  readonly heartbeats: number;
}

/** An installation: a bucket with the agent's certificate, a master key, an engine with one database. */
export class Installation {
  readonly storage = new TestStorage();
  readonly engine: TestEngine;
  readonly signingKey = SigningKey.generate();
  readonly agent = agentId("agent-1");
  readonly lines: string[] = [];
  readonly calls = {
    alerts: [] as { kind: string; database?: string }[],
    heartbeats: 0,
    /** The alerts the channel refused. */
    refused: 0,
    /** How each request asked to treat a redirection. */
    redirects: [] as RequestInit["redirect"][],
  };
  /** How far ahead of the machine's clock the database and the agent are, in milliseconds: a test moves it forward. */
  clockAhead = 0;
  readonly now = (): Date => new Date(Date.now() + this.clockAhead);
  /** The status the alert channel answers with: alerts count only when it is a success. */
  alertStatus = 200;
  #agent: Agent | undefined;
  #running: Promise<void> | undefined;

  private constructor(
    readonly master: KeyPair,
    readonly dataPath: string,
    engineOptions: FakeEngineOptions,
  ) {
    this.engine = new TestEngine({ now: this.now, ...engineOptions });
    this.engine.addDatabase("db-host");
  }

  static async create(engineOptions: FakeEngineOptions = {}): Promise<Installation> {
    const master = await ageStreamEncryption.generateKeyPair();
    const dataPath = await mkdtemp(join(tmpdir(), "pitrus-agent-"));
    const installation = new Installation(master, dataPath, engineOptions);
    await installation.storage.put(
      agentKey(installation.agent),
      certifyAgent(
        { agent: installation.agent, signingKey: installation.signingKey.verifyingKey, issued: new Date() },
        deriveCertificationKey(master.privateKey),
      ),
    );
    return installation;
  }

  get database(): ReturnType<FakeEngine["database"]> {
    return this.engine.database("db-host");
  }

  settings(database: Record<string, unknown> = {}, environment: Record<string, string> = {}): AgentSettings {
    return readSettings(
      {
        PITRUS_AGENT_SETTINGS_VERSION: "1",
        PITRUS_AGENT_ID: this.agent,
        PITRUS_AGENT_SIGNING_KEY: this.signingKey.toText().reveal(),
        PITRUS_MASTER_PUBLIC_KEY: this.master.publicKey,
        PITRUS_DATA_PATH: this.dataPath,
        PITRUS_S3_ENDPOINT: "https://storage.invalid",
        PITRUS_S3_REGION: "test",
        PITRUS_S3_BUCKET: "bucket",
        PITRUS_S3_ACCESS_KEY: S3_ACCESS_KEY,
        PITRUS_S3_SECRET_KEY: S3_SECRET_KEY,
        PITRUS_S3_TAG_PLACES: "true",
        PITRUS_ALERT_URL: ALERT_URL,
        PITRUS_HEARTBEAT_URL: HEARTBEAT_URL,
        PITRUS_FULL_BACKUP_EVERY: "7d",
        PITRUS_INCREMENTAL_BACKUP_EVERY: "1d",
        PITRUS_DATABASES: JSON.stringify([
          { id: "db-1", name: "Shop", engine: "fake", host: "db-host", port: 5432, account: "pitrus", ...database },
        ]),
        PITRUS_DATABASE_PASSWORD_DB_1: DATABASE_PASSWORD,
        ...environment,
      },
      ["fake"],
    );
  }

  /**
   * Starts the agent; a second start runs a new agent on the same volume, as after a restart. The rhythms named in
   * `fromSettings` are left to the delays of its settings, which the tests' own override otherwise.
   */
  start(
    settings: AgentSettings = this.settings(),
    timing: Partial<SupervisorTiming> = {},
    now: () => Date = this.now,
    fromSettings: readonly (keyof SupervisorTiming)[] = [],
  ): Agent {
    const rhythms = Object.fromEntries(
      Object.entries({ ...TEST_TIMING, ...timing }).filter(
        ([name]) => !fromSettings.includes(name as keyof SupervisorTiming),
      ),
    ) as Partial<SupervisorTiming>;
    const agent = new Agent({
      settings,
      now,
      storage: this.storage,
      engineFor: () => this.engine,
      log: new Logger((line) => this.lines.push(line), settings.secrets, {}, "debug"),
      timing: rhythms,
      fetch: (url, init) => {
        this.calls.redirects.push(init.redirect);
        if (url === ALERT_URL) {
          if (this.alertStatus >= 300) {
            this.calls.refused++;
            return Promise.resolve(new Response(null, { status: this.alertStatus }));
          }
          this.calls.alerts.push(JSON.parse(init.body as string) as { kind: string; database?: string });
        } else if (url === HEARTBEAT_URL) {
          this.calls.heartbeats++;
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      },
    });
    this.#agent = agent;
    this.#running = agent.start();
    return agent;
  }

  async stop(): Promise<void> {
    await this.#agent?.stop();
    await this.#running;
  }

  /** Stops the agent as a kill would: nothing more reaches the bucket, and what it held in memory is lost. */
  async kill(): Promise<void> {
    this.storage.failing = true;
    await this.stop();
    this.storage.failing = false;
  }

  /** Writes changes, a few milliseconds apart. */
  async write(count: number, every = 3): Promise<Date> {
    let last = this.now();
    for (let i = 0; i < count; i++) {
      last = this.now();
      this.database.write(last);
      await new Promise((resolve) => setTimeout(resolve, every));
    }
    return last;
  }

  /** The agent's newest state in the bucket, verified with its key (docs/adr/0061). */
  async state(): Promise<AgentState | undefined> {
    return (await findAgentState(this.storage, this.agent, this.signingKey.verifyingKey)).state;
  }

  async verify(): Promise<RepositoryReport> {
    return verifyRepository(this.storage, {
      certificationKey: deriveCertificationKey(this.master.privateKey).verifyingKey,
      master: { key: this.master.privateKey, encryption: ageStreamEncryption },
    });
  }

  /** The chains of the database, as a verification gives them. */
  async chains(): Promise<readonly ChainIndex[]> {
    const report = await this.verify();
    return report.agents.flatMap((agent) => agent.chains);
  }

  async window(): Promise<RestoreWindow> {
    return restoreWindow(await this.chains(), { engine: this.engine, now: new Date(this.now().getTime() + 1000) });
  }

  /**
   * The content of a segment as a restore reads it: its objects, decrypted with the keys of the chains that encrypt
   * them, end to end (docs/adr/0062).
   */
  async segmentContent(segment: IndexedSegment): Promise<string> {
    const chains = await this.chains();
    const chunks: Uint8Array[] = [];
    for (const object of segmentObjects(segment)) {
      const chain = chains.find((index) => index.chain === object.encryptedWith);
      if (chain === undefined) throw new Error("No chain of the key that encrypts the object.");
      const sealed = await readObjectBytes(this.storage, chain.sealedKeyObject.key, 1 << 20);
      if (sealed === undefined) throw new Error("No sealed key.");
      const key = await unsealChainKey(ageStreamEncryption, sealed, this.master.privateKey);
      const plaintext = await decryptVerifiedObject(this.storage, ageStreamEncryption, object, [key]);
      for await (const chunk of plaintext) chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  /** Every version of each segment the parts of a chain's index listed, in the order of the parts. */
  async history(chain: ChainIndex): Promise<Map<string, IndexedSegment[]>> {
    const versions = new Map<string, IndexedSegment[]>();
    let index: ChainIndex | undefined;
    for (let number = 0; number < chain.parts; number++) {
      const key = indexPartKey(chain.agent, chain.database, chain.chain, number);
      const bytes = await readObjectBytes(this.storage, key, 4 * 1024 * 1024);
      if (bytes === undefined) throw new Error(`Missing part ${key}`);
      const reading =
        index === undefined
          ? readChainIndex([{ key, bytes }], chain, this.signingKey.verifyingKey)
          : continueChainIndex(index, [{ key, bytes }], this.signingKey.verifyingKey);
      index = reading.index;
      for (const segment of index?.segments ?? []) {
        const list = versions.get(segment.name) ?? [];
        if (list.at(-1)?.object.key !== segment.object.key) list.push(segment);
        versions.set(segment.name, list);
      }
    }
    return versions;
  }

  async dispose(): Promise<void> {
    await this.stop();
    await rm(this.dataPath, { recursive: true, force: true });
  }
}

/**
 * Waits until a condition holds. Between two checks, it leaves the agent, which runs in the same process, at least as
 * long as the last check took: a check that verifies the whole repository would otherwise take nearly all the time of a
 * busy machine from the agent it waits for.
 */
export async function eventually<T>(
  check: () => Promise<T | undefined | false> | T | undefined | false,
  what: string,
  timeout = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  for (;;) {
    const started = Date.now();
    try {
      const value = await check();
      if (value !== undefined && value !== false) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}${lastError instanceof Error ? `: ${lastError.message}` : ""}`);
    }
    const took = Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, Math.max(20, took)));
  }
}
