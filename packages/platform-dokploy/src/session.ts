// A session with Dokploy for one API key: the queries of the platform seam, and the observation and application of
// each kind of step (docs/adr/0005-platform-seam.md, docs/adr/0014-dokploy-adapter.md).

import { CreatedServiceHidden, createdOneAtATime } from "./creations.js";
import { createHash } from "node:crypto";

import {
  type AgentDefinition,
  type Applicable,
  type BlockReason,
  type DatabaseDetails,
  type DatabaseHandle,
  type DatabaseRef,
  type DatabaseStatus,
  type DatabaseSummary,
  type PlatformRelease,
  type ServerSummary,
  type JobDefinition,
  type JobReport,
  type NotCopiedSetting,
  type Observation,
  type OwnImageEnd,
  type OwnImageUpdate,
  placeRef,
  type PlatformSession,
  type PlatformStep,
  type RenderedSettings,
  type RenameOutcome,
  type ResourceName,
  reportedExitCode,
  Secret,
  type StepOutcome,
  type StepPart,
  type TaskState,
} from "@pitrus/core";

import { type DokployClient, DokployError, passingFailure } from "./client.js";
import type { Json } from "./json.js";
import {
  checkComposeSize,
  environmentText,
  readJobOutline,
  renderAgent,
  renderJob,
  renderVolumeHelper,
  type RenderedService,
  volumeHelperName,
  wipeDatabase,
  wipeJob,
  wipeJobName,
  WIPE_TASK,
} from "./compose-file.js";
import {
  appNameFor,
  CREATED_MARK,
  createdByPitrus,
  DEPLOYED_MARK,
  deployedByPitrus,
  EMPTIED_MARK,
  emptiedByPitrus,
  fitsDerived,
  filePathFor,
  mountedByPitrus,
  postgresIdOf,
  postgresRef,
  serverIdOf,
  serverRefOf,
  SETTINGS_MARK,
  settingsCopiedByPitrus,
  STARTED_MARK,
  startedByPitrus,
} from "./names.js";
import { imageRepository, withImage } from "./own-image.js";
import { POSTGRES_ENGINE, POSTGRES_PORT } from "./postgres.js";
import {
  type Absent,
  type ComposeService,
  type Container,
  COPIED_SETTINGS,
  DokployKeyRefused,
  DokployReader,
  type Mount,
  type PostgresService,
  UNDESCRIBED_SETTINGS,
} from "./resources.js";
import { reportedStartup, storedStartup } from "./startup.js";
import { readDokployVersion, type DokployVersion } from "./version.js";

export { COPIED_SETTINGS } from "./resources.js";

/** How long the adapter waits, and how often it looks. */
export interface DokployTimings {
  /** A deployment of a database or of a compose service. 10 minutes by default. */
  readonly deployMs: number;
  /** A job's tasks, from their deployment to their end. 6 hours by default. */
  readonly jobMs: number;
  /** Between two looks at a deployment or a job. 3 seconds by default. */
  readonly pollMs: number;
  /**
   * How long a resumed step waits for the deployment of a job that Pitrus asked for before an interruption, before it
   * takes the request as lost and asks again. 2 minutes by default.
   */
  readonly queueMs: number;
}

export const DEFAULT_TIMINGS: DokployTimings = Object.freeze({
  deployMs: 600_000,
  jobMs: 21_600_000,
  pollMs: 3_000,
  queueMs: 120_000,
});

/** What a session needs beyond its key. */
export interface DokploySessionOptions {
  /** The address of Dokploy, whose creations go one at a time (`createdOneAtATime`). */
  readonly dokploy: string;
  /** The folder of the lock the creations take across the processes of the machine, if any (`createdOneAtATime`). */
  readonly creationLock?: string;
  /**
   * The Dokploy environment (`environmentId`) where the agent's service is created: the seam's agent carries a
   * server, not a place. Jobs go to the environment of their database.
   */
  readonly agentEnvironment?: string;
  readonly timings: DokployTimings;
  readonly sleep: (ms: number) => Promise<void>;
  /** The clock of the deadlines, in milliseconds. */
  readonly now: () => number;
  /** Writes a line when a creation is looked for after a call left unanswered, without a secret. */
  readonly log?: (line: string) => void;
}

function sameContent(a: Mount, b: Mount): boolean {
  return a.content?.reveal() === b.content?.reveal();
}

const JOB_TITLE = "Pitrus";
/** The length of the identifier Docker lists a container by, the start of the whole one, and names its host after. */
const SHORT_CONTAINER_ID = 12;
const SETTINGS_DIGEST = "pitrus-settings ";

function pending(remaining: readonly StepPart[]): Observation {
  return { state: "pending", remaining };
}

/**
 * A blocked observation, naming the resource in cause by the name Dokploy shows it, when the adapter knows it: a
 * service, a volume or a mounted file's path. Never a secret.
 */
function blocked(reason: BlockReason, resource: string | undefined): Observation {
  return { state: "blocked", reason, ...(resource === undefined ? {} : { resource }) };
}

/** The name a step gives a database by, if it gives one rather than a reference. */
function nameIn(handle: DatabaseHandle): string | undefined {
  return "name" in handle ? handle.name : undefined;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function contentText(content: string | Secret): string {
  return content instanceof Secret ? content.reveal() : content;
}

/** Where a run of items starts in a list, or -1. */
function runIndex(list: readonly string[], run: readonly string[]): number {
  if (run.length === 0) return 0;
  for (let i = 0; i + run.length <= list.length; i++) {
    if (run.every((item, j) => list[i + j] === item)) return i;
  }
  return -1;
}

function failed(state: TaskState): boolean {
  return state.state === "stopped-without-result" || (state.state === "exited" && state.exitCode !== 0);
}

function finished(state: TaskState): boolean {
  return state.state === "exited" || state.state === "stopped-without-result";
}

/** The digest of an agent's settings, carried by the description of the deployment that applied them. */
function settingsDigest(rendered: RenderedService, environment: string): string {
  return createHash("sha256").update(rendered.composeFile).update("\0").update(environment).digest("hex");
}

/** The status of a database, as the seam names it. */
export function statusOf(database: PostgresService): DatabaseStatus {
  switch (database.applicationStatus) {
    case "done":
      return "running";
    case "running":
      return "starting";
    case "error":
      return "failed";
    default:
      // `idle`: never deployed, or stopped. Dokploy does not tell them apart; Pitrus does for the databases it
      // created, which it marks before their first start. A database it did not create is taken as stopped, so that
      // its data volume is never taken for an empty one.
      return createdByPitrus(database.description) && !startedByPitrus(database.description)
        ? "never-started"
        : "stopped";
  }
}

/** The data volume of a database: the volume Dokploy created with it, or its only volume. */
function dataMount(database: PostgresService): Mount | undefined {
  const volumes = database.mounts.filter((mount) => mount.type === "volume");
  return volumes.find((mount) => mount.volumeName === `${database.appName}-data`) ?? volumes[0];
}

function fileMounts(database: PostgresService): Mount[] {
  return database.mounts.filter((mount) => mount.type === "file");
}

/**
 * What a creation gives, from `apply` or from an `observe` that finds it done (a resumed procedure goes only through
 * the latter): the copy, and the original's running settings it could not be given.
 */
function createdOutcome(database: PostgresService, original: PostgresService): StepOutcome {
  const volume = dataMount(database)?.volumeName;
  const notCopied = notCopiedSettings(database, original);
  return {
    database: postgresRef(database.postgresId),
    dataVolumes: volume === undefined ? [] : [volume],
    host: database.appName,
    image: database.image,
    ...(notCopied.length === 0 ? {} : { notCopied }),
  };
}

/**
 * The settings of the original that a copy given them does not hold: those openapi.json does not describe, which a
 * release of Dokploy may stop taking without an error.
 */
function notCopiedSettings(copy: PostgresService, original: PostgresService): NotCopiedSetting[] {
  return Object.entries(UNDESCRIBED_SETTINGS)
    .filter(([setting]) => !same(copy.raw[setting], original.raw[setting]))
    .map(([, reported]) => reported);
}

/**
 * The settings a copy of a database is given: the original's, with the command, arguments and environment of the
 * start-up the step gives in place of the original's, when it gives one.
 */
function copiedSettings(original: PostgresService, startup: RenderedSettings | undefined): Json {
  return startup === undefined ? original.raw : { ...original.raw, ...storedStartup(original, startup) };
}

/** The settings whose difference asks for them again: those Dokploy is known to keep. */
const DESCRIBED_SETTINGS = COPIED_SETTINGS.filter((setting) => !(setting in UNDESCRIBED_SETTINGS));

/** Where an `apply` reports what it creates; passed down by argument, never kept by the session. */
type OnCreated = ((resource: string) => Promise<void>) | undefined;

/**
 * A service this adapter created, as the shell keeps it for the step (`onCreated`): its kind, its identifier and its
 * name, which an error may name. Opaque to the core.
 */
interface CreatedReference {
  readonly kind: "postgres" | "compose";
  readonly id: string;
  readonly name: string;
}

function createdReference(reference: CreatedReference): string {
  return JSON.stringify(reference);
}

function readCreated(text: string): CreatedReference | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const { kind, id, name } = value as Record<string, unknown>;
    return (kind === "postgres" || kind === "compose") && typeof id === "string" && typeof name === "string"
      ? { kind, id, name }
      : undefined;
  } catch {
    return undefined;
  }
}

/** A session with Dokploy. */
export class DokploySession implements PlatformSession {
  readonly #client: DokployClient;
  readonly #read: DokployReader;
  /** The environment of each database this session read by its name, to tell a deleted one from a hidden one. */
  readonly #places = new Map<string, string>();
  readonly #options: DokploySessionOptions;
  #ready: Promise<DokployVersion> | undefined;

  constructor(client: DokployClient, options: DokploySessionOptions) {
    this.#client = client;
    this.#read = new DokployReader(client);
    this.#options = options;
  }

  /**
   * The release of the panel, and whether the adapter supports it (architecture, section 7). Read once, before the
   * session's first call: it checks the key too.
   * @throws DokployKeyRefused If Dokploy refuses the key.
   */
  version(): Promise<DokployVersion> {
    this.#ready ??= readDokployVersion(this.#client).catch((error: unknown) => {
      this.#ready = undefined;
      if (error instanceof DokployError && (error.status === 401 || error.status === 403)) {
        throw new DokployKeyRefused();
      }
      throw error;
    });
    return this.#ready;
  }

  async release(): Promise<PlatformRelease> {
    const { release, supported } = await this.version();
    return { name: release, supported };
  }

  async listServers(): Promise<readonly ServerSummary[]> {
    await this.version();
    return (await this.#read.remoteServerNames()).map((server) => ({
      ref: serverRefOf(server.serverId),
      name: server.name,
    }));
  }

  async listDatabases(): Promise<readonly DatabaseSummary[]> {
    await this.version();
    const listing = await this.#read.list();
    const summaries: DatabaseSummary[] = [];
    for (const item of listing.postgres) {
      const database = await this.#read.postgres(item.id);
      if (typeof database !== "string") summaries.push(this.#summary(database));
    }
    return summaries;
  }

  async readDatabase(handle: DatabaseHandle): Promise<DatabaseDetails | undefined> {
    await this.version();
    const database = await this.#find(handle);
    return database === undefined ? undefined : this.#details(database);
  }

  async renameDatabase(ref: DatabaseRef, name: string): Promise<RenameOutcome> {
    await this.version();
    const database = await this.#find({ ref });
    if (database === undefined) return "unseen";
    if (createdByPitrus(database.description)) return "created-by-pitrus";
    // Its host name, `appName`, is another field, which Dokploy never changes here: no container is touched.
    await this.#client.post("postgres.update", { postgresId: database.postgresId, name });
    // Dokploy drops a field it does not take without an error: only the name read back tells.
    return (await this.#reread(database)).name === name ? "renamed" : "not-taken";
  }

  async updateOwnImage(container: string, image: string): Promise<OwnImageUpdate> {
    await this.version();
    const service = await this.#ownService(container, imageRepository(image));
    if (service === undefined) return { state: "unseen" };
    // Dokploy runs the file it holds only when it is the source: it reads the others from their Git repository.
    const composeFile = service.sourceType === "raw" ? withImage(service.composeFile, image) : undefined;
    if (composeFile === undefined) return { state: "not-editable" };
    const { composeId } = service;
    const before = await this.#deploymentsOf(service);
    if (composeFile !== service.composeFile) {
      await this.#client.post("compose.update", { composeId, composeFile });
      const read = await this.#read.compose(composeId);
      if (typeof read === "string" || read.composeFile !== composeFile) return { state: "not-taken" };
    }
    try {
      await this.#client.post("compose.deploy", { composeId, title: JOB_TITLE, description: `pitrus-image ${image}` });
    } catch (error) {
      // An answer lost on its way may be that of a deployment that goes on: its end tells. Any other is a refusal.
      if (!passingFailure(error)) {
        await this.#putBack(service, composeFile);
        throw error;
      }
    }
    return { state: "asked", ended: this.#endOfOwnUpdate(service, composeFile, before) };
  }

  async readDatabaseLogs(handle: DatabaseHandle, lines: number): Promise<readonly string[]> {
    await this.version();
    const database = await this.#find(handle);
    return database === undefined ? [] : this.#read.postgresLogs(database.postgresId, lines);
  }

  async readJob(name: ResourceName): Promise<JobReport | undefined> {
    await this.version();
    const compose = await this.#read.composeByName(name);
    if (compose === undefined || !createdByPitrus(compose.description)) {
      return undefined;
    }
    return (await this.#jobState(compose)).report;
  }

  async readJobLogs(name: ResourceName, task: string, lines: number): Promise<readonly string[]> {
    await this.version();
    const compose = await this.#read.composeByName(name);
    if (compose === undefined || !createdByPitrus(compose.description)) {
      return [];
    }
    const container = (await this.#read.containers(compose)).find(
      (item) => item.name === `${compose.appName}-${task}-1`,
    );
    return container === undefined ? [] : this.#read.containerLogs(compose, container.containerId, lines);
  }

  async observe(step: PlatformStep, created: readonly string[] = []): Promise<Observation> {
    await this.version();
    // A service the step created and that the key no longer sees, as when another creation rewrote the member's list
    // at the same time: the step stops on it again, never creating a second one beside it, since Dokploy gives each
    // creation a name of its own and the step's could not find it by name (ADR 0014).
    for (const text of created) {
      const reference = readCreated(text);
      if (reference === undefined) continue;
      const read =
        reference.kind === "postgres"
          ? await this.#read.postgres(reference.id)
          : await this.#read.compose(reference.id);
      if (read === "hidden") throw new CreatedServiceHidden(reference.name);
    }
    switch (step.kind) {
      case "configure-database":
        return this.#observeConfigure(step);
      case "restart-database":
        return (await this.#find(step.database)) === undefined
          ? blocked("not-found", nameIn(step.database))
          : { state: "unknown" };
      case "create-database":
        return this.#observeCreate(step.name, step.like, step.startup);
      case "start-database": {
        const database = await this.#find(step.database);
        if (database === undefined) return blocked("not-found", nameIn(step.database));
        const status = statusOf(database);
        return status === "running" || status === "starting"
          ? { state: "done", outcome: { database: postgresRef(database.postgresId) } }
          : pending(["start"]);
      }
      case "stop-database": {
        // Done once Dokploy no longer runs it: a database it stopped, or one that never ran.
        const database = await this.#find(step.database);
        if (database === undefined) return blocked("not-found", nameIn(step.database));
        const status = statusOf(database);
        return status === "stopped" || status === "never-started"
          ? { state: "done", outcome: { database: postgresRef(database.postgresId) } }
          : pending(["stop"]);
      }
      case "run-job":
        return this.#observeJob(step.job);
      case "delete-job":
      case "delete-agent":
        return this.#observeDeletion(step.name, serverIdOf(step.server));
      case "deploy-agent":
        return this.#observeAgent(step.agent);
      case "delete-database": {
        // Done only when Dokploy says the database does not exist: a database the key's user was not given is
        // blocked, and a key Dokploy refuses fails the observation (DokployKeyRefused).
        const database = await this.#lookup(step.database);
        if (database === "gone") {
          // Deleted, and its wipe job, which Pitrus deletes last, left.
          const wipe = "name" in step.database ? await this.#wipeJobOf(step.database.name) : undefined;
          return wipe === undefined ? { state: "done", outcome: {} } : pending(["delete"]);
        }
        if (database === "hidden") return blocked("not-found", nameIn(step.database));
        return createdByPitrus(database.description)
          ? pending(["delete"])
          : blocked("not-created-by-pitrus", database.name);
      }
    }
  }

  async apply(
    step: PlatformStep,
    observed: Applicable,
    onCreated?: (resource: string) => Promise<void>,
  ): Promise<StepOutcome> {
    return this.#applyStep(step, observed, onCreated);
  }

  /** Each `apply` passes its own `onCreated` down to what creates: two at once on a session never mix. */
  async #applyStep(step: PlatformStep, observed: Applicable, onCreated: OnCreated): Promise<StepOutcome> {
    await this.version();
    const remains = (part: StepPart): boolean => observed.state === "unknown" || observed.remaining.includes(part);
    switch (step.kind) {
      case "configure-database":
        return this.#applyConfigure(step, remains);
      case "restart-database": {
        const database = await this.#require(step.database);
        await this.#deployDatabase(database);
        return { database: postgresRef(database.postgresId) };
      }
      case "create-database":
        return this.#applyCreate(step.name, step.like, step.startup, step.image, remains, onCreated);
      case "start-database": {
        const database = await this.#require(step.database);
        if (!startedByPitrus(database.description) && createdByPitrus(database.description)) {
          // Marked first: from now on the volume is never taken for an empty one, even if the start is interrupted.
          await this.#client.post("postgres.update", {
            postgresId: database.postgresId,
            description: `${database.description ?? CREATED_MARK} ${STARTED_MARK}`,
          });
        }
        await this.#deployDatabase(database);
        return { database: postgresRef(database.postgresId) };
      }
      case "stop-database": {
        // Stopped, its data volume and settings kept: the person may start it again from Dokploy.
        const database = await this.#require(step.database);
        await this.#stopDatabase(database);
        return { database: postgresRef(database.postgresId) };
      }
      case "run-job":
        return this.#applyJob(step.job, remains, onCreated);
      case "delete-job":
      case "delete-agent":
        await this.#deleteCompose(step.name, true, { serverId: serverIdOf(step.server) });
        return {};
      case "deploy-agent":
        await this.#applyAgent(step.agent, remains, onCreated);
        return {};
      case "delete-database":
        await this.#applyDeleteDatabase(step.database, onCreated);
        return {};
    }
  }

  // Databases.

  #summary(database: PostgresService): DatabaseSummary {
    return {
      ref: postgresRef(database.postgresId),
      name: database.name,
      engine: POSTGRES_ENGINE,
      image: database.image,
      server: serverRefOf(database.serverId),
      ...(database.serverName === undefined ? {} : { serverName: database.serverName }),
      place: database.place,
      placeRef: placeRef(database.environmentId),
    };
  }

  #details(database: PostgresService): DatabaseDetails {
    const data = dataMount(database);
    return {
      ...this.#summary(database),
      host: database.appName,
      port: POSTGRES_PORT,
      mainUser: database.databaseUser,
      ...(database.databasePassword === undefined ? {} : { mainPassword: database.databasePassword }),
      startup: reportedStartup(database),
      // A mounted file may hold credentials: its content is handed over as a secret, which no log shows.
      files: fileMounts(database).map((mount) => ({ path: mount.mountPath, content: mount.content ?? Secret.of("") })),
      dataVolumes: data?.volumeName === undefined ? [] : [data.volumeName],
      dataPath: data?.mountPath ?? "",
      status: statusOf(database),
      onPlatformNetwork: database.onPlatformNetwork,
    };
  }

  /** A database, or why the key does not get it. A reference this adapter did not give is hidden, never gone. */
  async #lookup(handle: DatabaseHandle): Promise<PostgresService | Absent> {
    if ("name" in handle) {
      return this.#lookupByName(handle.name);
    }
    const postgresId = postgresIdOf(handle.ref);
    return postgresId === undefined ? "hidden" : this.#read.postgres(postgresId);
  }

  /**
   * A database by its name. One the key no longer lists is gone only if the key still sees the environment it was
   * in: the one this session read it in, or the one of its wipe job, which Pitrus deletes after the database.
   * Otherwise the key may have lost access to it, and it is hidden.
   */
  async #lookupByName(name: ResourceName): Promise<PostgresService | Absent> {
    const found = await this.#read.postgresByName(name);
    if (typeof found === "string") return found;
    if (!("unlisted" in found)) {
      this.#places.set(name, found.environmentId);
      return found;
    }
    const place = this.#places.get(name) ?? (await this.#wipeJobOf(name))?.environmentId;
    if (place === undefined || !found.unlisted.has(place)) return "hidden";
    this.#places.set(name, place);
    return "gone";
  }

  /** The wipe job of a database, if Pitrus created it and it is left. */
  async #wipeJobOf(name: ResourceName): Promise<ComposeService | undefined> {
    const job = await this.#read.composeByName(wipeJobName(name));
    return job !== undefined && createdByPitrus(job.description) ? job : undefined;
  }

  async #find(handle: DatabaseHandle): Promise<PostgresService | undefined> {
    const database = await this.#lookup(handle);
    return typeof database === "string" ? undefined : database;
  }

  async #require(handle: DatabaseHandle): Promise<PostgresService> {
    const database = await this.#find(handle);
    if (database === undefined) {
      throw new Error("The database of the step is not there, or the key does not see it.");
    }
    return database;
  }

  /**
   * Stops a database, and returns once Dokploy says it no longer runs: the answer of `postgres.stop` does not say the
   * container stopped. Bounded by the time of a deployment.
   */
  async #stopDatabase(database: PostgresService): Promise<void> {
    const { deployMs, pollMs } = this.#options.timings;
    await this.#client.post("postgres.stop", { postgresId: database.postgresId }, deployMs);
    const deadline = this.#options.now() + deployMs;
    for (;;) {
      const status = statusOf(await this.#reread(database));
      if (status === "stopped" || status === "never-started") return;
      if (this.#options.now() > deadline) {
        throw new Error("Dokploy did not report the database stopped in time.");
      }
      await this.#options.sleep(pollMs);
    }
  }

  async #reread(database: PostgresService): Promise<PostgresService> {
    const after = await this.#read.postgres(database.postgresId);
    if (typeof after === "string") {
      throw new Error("The database is gone, or the key no longer sees it.");
    }
    return after;
  }

  /** Deploys a database, which starts or restarts it with its stored settings, and waits until it runs. */
  async #deployDatabase(database: PostgresService): Promise<void> {
    await this.#client.post("postgres.deploy", { postgresId: database.postgresId }, this.#options.timings.deployMs);
    if (statusOf(await this.#reread(database)) !== "running") {
      throw new Error("The database's deployment did not end with the database running.");
    }
  }

  async #observeConfigure(step: Extract<PlatformStep, { kind: "configure-database" }>): Promise<Observation> {
    if (step.rendered.channel !== "arguments") {
      throw new Error("Dokploy takes start-up settings as arguments.");
    }
    const database = await this.#find(step.database);
    if (database === undefined) {
      return blocked("not-found", nameIn(step.database));
    }
    const present = step.presence === "present";
    const remaining: StepPart[] = [];
    for (const file of step.files) {
      const content = contentText(file.content);
      const atPath = fileMounts(database).filter((mount) => mount.mountPath === file.path);
      if (present) {
        if (atPath.some((mount) => mount.content?.reveal() === content)) continue;
        // A file of the user's at the path is never replaced: only one Pitrus mounted is.
        if (atPath.some((mount) => !mountedByPitrus(mount.filePath))) return blocked("name-taken", file.path);
        if (!remaining.includes("files")) remaining.push("files");
      } else if (atPath.some((mount) => mountedByPitrus(mount.filePath)) && !remaining.includes("files")) {
        remaining.push("files");
      }
    }
    const items = step.rendered.arguments;
    if (items.length > 0 && runIndex(database.args, items) >= 0 !== present) remaining.push("settings");
    return remaining.length === 0
      ? { state: "done", outcome: { database: postgresRef(database.postgresId) } }
      : pending(remaining);
  }

  async #applyConfigure(
    step: Extract<PlatformStep, { kind: "configure-database" }>,
    remains: (part: StepPart) => boolean,
  ): Promise<StepOutcome> {
    if (step.rendered.channel !== "arguments") {
      throw new Error("Dokploy takes start-up settings as arguments.");
    }
    const database = await this.#require(step.database);
    if (remains("files")) {
      for (const file of step.files) {
        const content = contentText(file.content);
        const atPath = fileMounts(database).filter((mount) => mount.mountPath === file.path);
        const own = atPath.filter((mount) => mountedByPitrus(mount.filePath));
        if (step.presence === "absent") {
          // Only a file Pitrus mounted: a file of the user's at the same path stays.
          for (const mount of own) {
            await this.#client.post("mounts.remove", { mountId: mount.mountId });
          }
        } else if (!atPath.some((mount) => mount.content?.reveal() === content)) {
          const [first] = own;
          if (first !== undefined) {
            await this.#client.post("mounts.update", { mountId: first.mountId, content });
          } else if (atPath.length > 0) {
            throw new Error("A file of the user's is mounted at the path of a file Pitrus mounts.");
          } else {
            await this.#client.post("mounts.create", {
              type: "file",
              content,
              mountPath: file.path,
              filePath: filePathFor(file.path),
              serviceId: database.postgresId,
              serviceType: "postgres",
            });
          }
        }
      }
    }
    if (remains("settings")) {
      const args = [...database.args];
      const items = step.rendered.arguments;
      const at = runIndex(args, items);
      if (step.presence === "present" && at < 0) args.push(...items);
      if (step.presence === "absent" && at >= 0) args.splice(at, items.length);
      await this.#client.post("postgres.update", { postgresId: database.postgresId, args });
    }
    return { database: postgresRef(database.postgresId) };
  }

  /** What a copy lacks of its original: its settings, its files. */
  #copyRemaining(copy: PostgresService, like: PostgresService, startup: RenderedSettings | undefined): StepPart[] {
    const remaining: StepPart[] = [];
    const wanted = copiedSettings(like, startup);
    // The mark comes with the settings, in one call: once it is there, a setting Dokploy did not take is reported,
    // never asked for again, which would not end.
    const settingsCopied =
      settingsCopiedByPitrus(copy.description) &&
      DESCRIBED_SETTINGS.every((name) => same(copy.raw[name], wanted[name]));
    if (!settingsCopied) remaining.push("copy-settings");
    const copyFiles = fileMounts(copy);
    const filesCopied = fileMounts(like).every((file) =>
      copyFiles.some((mount) => mount.mountPath === file.mountPath && sameContent(mount, file)),
    );
    if (!filesCopied) remaining.push("copy-files");
    return remaining;
  }

  async #observeCreate(
    name: ResourceName,
    like: DatabaseRef,
    startup: RenderedSettings | undefined,
  ): Promise<Observation> {
    const existing = await this.#find({ name });
    const original = await this.#find({ ref: like });
    if (existing === undefined) {
      return original === undefined
        ? blocked("not-found", undefined)
        : pending(["create", "copy-settings", "copy-files"]);
    }
    if (!createdByPitrus(existing.description)) {
      return blocked("name-taken", existing.name);
    }
    if (original === undefined) {
      return blocked("not-found", undefined);
    }
    const remaining = this.#copyRemaining(existing, original, startup);
    return remaining.length === 0 ? { state: "done", outcome: createdOutcome(existing, original) } : pending(remaining);
  }

  async #applyCreate(
    name: ResourceName,
    like: DatabaseRef,
    startup: RenderedSettings | undefined,
    image: string | undefined,
    remains: (part: StepPart) => boolean,
    onCreated: OnCreated,
  ): Promise<StepOutcome> {
    const original = await this.#require({ ref: like });
    let created = await this.#find({ name });
    if (created === undefined && remains("create")) {
      if (original.databasePassword === undefined) {
        throw new Error("The key cannot read the original's main password, which the copy keeps.");
      }
      const password = original.databasePassword;
      created = await createdOneAtATime(
        this.#options.dokploy,
        async () => {
          let postgresId: unknown;
          try {
            const answer = await this.#client.post("postgres.create", {
              name,
              appName: appNameFor(name),
              description: CREATED_MARK,
              databaseName: original.databaseName,
              databaseUser: original.databaseUser,
              databasePassword: password.reveal(),
              dockerImage: image ?? original.image,
              environmentId: original.environmentId,
              ...(original.serverId === undefined ? {} : { serverId: original.serverId }),
            });
            postgresId =
              typeof answer === "object" && answer !== null && "postgresId" in answer ? answer.postgresId : "";
          } catch (error) {
            postgresId = (await this.#createdUnseen(error, () => this.#find({ name }))).postgresId;
          }
          // Kept by the shell before it is read back: a resumed step reads it by its identifier.
          if (typeof postgresId === "string" && postgresId !== "") {
            await onCreated?.(createdReference({ kind: "postgres", id: postgresId, name }));
          }
          const read = typeof postgresId === "string" ? await this.#read.postgres(postgresId) : "gone";
          if (read === "hidden") throw new CreatedServiceHidden(name);
          return typeof read === "string" ? undefined : read;
        },
        this.#options.creationLock,
      );
    }
    if (created === undefined) {
      throw new Error("The created database cannot be read back.");
    }
    if (remains("copy-settings")) {
      const wanted = copiedSettings(original, startup);
      const settings = Object.fromEntries(
        COPIED_SETTINGS.filter((key) => wanted[key] !== undefined).map((key) => [key, wanted[key]]),
      );
      await this.#client.post("postgres.update", {
        postgresId: created.postgresId,
        ...settings,
        ...(settingsCopiedByPitrus(created.description)
          ? {}
          : { description: `${created.description ?? CREATED_MARK} ${SETTINGS_MARK}` }),
      });
    }
    if (remains("copy-files")) {
      const copyFiles = fileMounts(created);
      for (const file of fileMounts(original)) {
        if (copyFiles.some((mount) => mount.mountPath === file.mountPath && sameContent(mount, file))) continue;
        await this.#client.post("mounts.create", {
          type: "file",
          content: file.content?.reveal() ?? "",
          mountPath: file.mountPath,
          filePath: file.filePath ?? filePathFor(file.mountPath),
          serviceId: created.postgresId,
          serviceType: "postgres",
        });
      }
    }
    return createdOutcome(await this.#reread(created), original);
  }

  /**
   * Empties a database's data volume, then deletes the database (`postgres.remove` keeps the volume). A resumed
   * deletion waits for a wipe job already asked for, and does not empty a volume it marked as emptied again.
   */
  async #applyDeleteDatabase(handle: DatabaseHandle, onCreated: OnCreated): Promise<void> {
    const found = await this.#lookup(handle);
    if (found === "gone" && "name" in handle) {
      // Deleted already: its wipe job is left.
      await this.#deleteCompose(wipeJobName(handle.name), true);
      return;
    }
    if (typeof found === "string") {
      throw new Error("The database of the step is not there, or the key does not see it.");
    }
    const database = found;
    if (!createdByPitrus(database.description)) {
      throw new Error("Pitrus deletes only the databases it created.");
    }
    const volume = dataMount(database)?.volumeName;
    const job = wipeJob(database.name, postgresRef(database.postgresId), database.image);
    if (!emptiedByPitrus(database.description)) {
      // Emptied only once Dokploy says it stopped: under a database that still runs, the volume would be lost to it.
      if (statusOf(database) !== "never-started") await this.#stopDatabase(database);
      if (volume !== undefined) {
        if (await this.#wipeAskedFor(job.name)) {
          await this.#awaitQueuedDeployment(job.name);
        } else {
          await this.#deleteCompose(job.name, true);
          await this.#deployJob(job.name, database, renderJob(job, wipeDatabase(database.image, volume)), onCreated);
        }
        const state = await this.#waitForJob(job.name);
        const result = state.report.tasks[WIPE_TASK];
        if (result?.state !== "exited" || result.exitCode !== 0) {
          throw new Error("The data volume of the database could not be emptied; the database is kept.");
        }
      }
      await this.#client.post("postgres.update", {
        postgresId: database.postgresId,
        description: `${database.description ?? CREATED_MARK} ${EMPTIED_MARK}`,
      });
    }
    // A database named by its name keeps its wipe job until it is removed: the job tells, on a resume, that the key
    // still sees the environment the database was in. One named by its reference needs no such trace.
    if ("ref" in handle) await this.#deleteCompose(job.name, true);
    await this.#client.post("postgres.remove", { postgresId: database.postgresId }, this.#options.timings.deployMs);
    if ("name" in handle) await this.#deleteCompose(job.name, true);
  }

  /** Whether a wipe job was asked for and has not failed: queued, running, or done. */
  async #wipeAskedFor(name: string): Promise<boolean> {
    const compose = await this.#read.composeByName(name);
    if (compose === undefined || !deployedByPitrus(compose.description)) return false;
    if (readJobOutline(compose.composeFile) === undefined) return false;
    const state = await this.#jobState(compose);
    return !state.deployed || !Object.values(state.report.tasks).some(failed);
  }

  // Jobs.

  /** The state of each task of a job, and whether all have ended. */
  async #jobState(compose: ComposeService): Promise<{ report: JobReport; over: boolean; deployed: boolean }> {
    const outline = readJobOutline(compose.composeFile);
    if (outline === undefined) {
      throw new Error("The job's compose file is not one Pitrus wrote.");
    }
    const deployments = await this.#read.deployments(compose.composeId);
    const latest = deployments[0];
    const deploymentOver = latest !== undefined && latest.status !== "running";
    // On a remote server Dokploy does not reach, no container would read as a job that failed: the check fails instead.
    const containers =
      latest === undefined ? [] : await this.#reached(compose.serverId, await this.#read.containers(compose));
    const raw = new Map<string, TaskState>();
    for (const task of outline.tasks) {
      const container = containers.find((item) => item.name === `${compose.appName}-${task.name}-1`);
      let state: TaskState;
      if (container === undefined || container.state === "created") {
        state = deploymentOver ? { state: "stopped-without-result" } : { state: "waiting" };
      } else if (container.state === "exited" || container.state === "dead") {
        const logs = await this.#read.containerLogs(compose, container.containerId, 20);
        const code = reportedExitCode(task.name, logs);
        state = code === undefined ? { state: "stopped-without-result" } : { state: "exited", exitCode: code };
      } else {
        state = { state: "running" };
      }
      raw.set(task.name, state);
    }
    // A task that waits for one that failed never runs: its wrapper skips it, or would wait forever after a task
    // stopped without leaving its code.
    const after = new Map(outline.tasks.map((task) => [task.name, task.after]));
    const doomed = (name: string, seen: Set<string>): boolean =>
      (after.get(name) ?? []).some((before) => {
        if (seen.has(before)) return false;
        seen.add(before);
        const state = raw.get(before);
        return (state !== undefined && failed(state)) || doomed(before, seen);
      });
    const tasks: Record<string, TaskState> = {};
    for (const task of outline.tasks) {
      const state = raw.get(task.name) ?? { state: "waiting" };
      if (!finished(state) && doomed(task.name, new Set())) {
        tasks[task.name] = { state: "stopped-without-result" };
      } else if (state.state === "running" && task.after.some((before) => raw.get(before)?.state !== "exited")) {
        tasks[task.name] = { state: "waiting" };
      } else {
        tasks[task.name] = state;
      }
    }
    const report: JobReport = { name: compose.name as ResourceName, tasks };
    return { report, over: Object.values(tasks).every(finished), deployed: latest !== undefined };
  }

  /**
   * The compose file and the environment of a job, checked before anything is written: a value Dokploy would change,
   * a task's name or an order the wrapper cannot follow fail the step before it creates anything.
   */
  #renderJob(job: JobDefinition, database: PostgresService): RenderedService {
    const rendered = renderJob(job, { image: database.image, dataVolume: dataMount(database)?.volumeName ?? "" });
    environmentText(rendered.environment);
    return rendered;
  }

  async #observeJob(job: JobDefinition): Promise<Observation> {
    const database = await this.#find(job.database);
    if (database === undefined) {
      return blocked("not-found", nameIn(job.database));
    }
    this.#renderJob(job, database);
    const compose = await this.#read.composeByName(job.name);
    if (compose === undefined) {
      const mountsVolume = job.tasks.some((task) => task.dataVolumePath !== undefined);
      return mountsVolume && statusOf(database) !== "never-started"
        ? blocked("volume-not-empty", dataMount(database)?.volumeName ?? database.name)
        : pending(["deploy", "run"]);
    }
    // A job runs on its database's server: one of that name elsewhere is another's, never this one resumed.
    if (!createdByPitrus(compose.description) || compose.serverId !== database.serverId) {
      return blocked("name-taken", compose.name);
    }
    if (readJobOutline(compose.composeFile) === undefined) {
      return pending(["deploy", "run"]);
    }
    const state = await this.#jobState(compose);
    if (!state.deployed) {
      // Asked for before an interruption, the deployment may still be in Dokploy's queue: deploying again would run
      // the tasks twice.
      return deployedByPitrus(compose.description) ? pending(["run"]) : pending(["deploy", "run"]);
    }
    if (Object.values(state.report.tasks).some(failed)) {
      return { state: "blocked", reason: "job-failed", job: state.report };
    }
    return state.over ? { state: "done", outcome: { job: state.report } } : pending(["run"]);
  }

  async #applyJob(
    job: JobDefinition,
    remains: (part: StepPart) => boolean,
    onCreated: OnCreated,
  ): Promise<StepOutcome> {
    const database = await this.#require(job.database);
    const rendered = this.#renderJob(job, database);
    if (remains("deploy")) {
      if (job.tasks.some((task) => task.dataVolumePath !== undefined)) {
        if (statusOf(database) !== "never-started") {
          throw new Error("A job mounts the data volume of a database that has started.");
        }
        await this.#createDataVolume(job.name, database, dataMount(database)?.volumeName ?? "", onCreated);
      }
      await this.#deployJob(job.name, database, rendered, onCreated);
    } else {
      await this.#awaitQueuedDeployment(job.name);
    }
    const state = await this.#waitForJob(job.name);
    return { job: state.report };
  }

  /**
   * Creates the data volume of a database that never started, through a helper deleted without its volumes: the
   * volume then belongs to no compose project that Pitrus deletes with its volumes.
   */
  async #createDataVolume(
    jobName: string,
    database: PostgresService,
    volume: string,
    onCreated: OnCreated,
  ): Promise<void> {
    if (volume.length === 0) {
      throw new Error("The database has no data volume.");
    }
    const helper = volumeHelperName(jobName);
    await this.#deleteCompose(helper, false);
    const compose = await this.#upsertCompose(
      helper,
      database.environmentId,
      database.serverId,
      renderVolumeHelper(database.image, volume),
      onCreated,
    );
    await this.#deployCompose(compose, "Pitrus data volume");
    await this.#deleteCompose(helper, false);
  }

  /** Creates or updates a job's compose service, marks it, and deploys it. */
  async #deployJob(
    name: string,
    database: PostgresService,
    rendered: RenderedService,
    onCreated: OnCreated,
  ): Promise<void> {
    const compose = await this.#upsertCompose(name, database.environmentId, database.serverId, rendered, onCreated);
    if (!deployedByPitrus(compose.description)) {
      await this.#client.post("compose.update", {
        composeId: compose.composeId,
        description: `${CREATED_MARK} ${DEPLOYED_MARK}`,
      });
    }
    await this.#deployCompose(compose, "Pitrus job");
  }

  /**
   * Waits for the deployment of a job that Pitrus asked for before an interruption, which Dokploy may still hold in
   * its queue; asks again only once it waited `queueMs` without one.
   */
  async #awaitQueuedDeployment(name: string): Promise<void> {
    const compose = await this.#read.composeByName(name);
    if (compose === undefined) {
      throw new Error("The job is gone before it ran.");
    }
    const { pollMs, queueMs } = this.#options.timings;
    const deadline = this.#options.now() + queueMs;
    for (;;) {
      if ((await this.#read.deployments(compose.composeId)).length > 0) return;
      if (this.#options.now() > deadline) break;
      await this.#options.sleep(pollMs);
    }
    await this.#deployCompose(compose, "Pitrus job");
  }

  /** Waits until every task of a job has ended. */
  async #waitForJob(name: string): Promise<{ report: JobReport }> {
    const { jobMs, pollMs } = this.#options.timings;
    const deadline = this.#options.now() + jobMs;
    for (;;) {
      const compose = await this.#read.composeByName(name);
      if (compose === undefined) {
        throw new Error("The job is gone while it ran.");
      }
      const state = await this.#jobState(compose);
      if (state.over) {
        return state;
      }
      if (this.#options.now() > deadline) {
        throw new Error("The job's tasks did not end in time.");
      }
      await this.#options.sleep(pollMs);
    }
  }

  // Compose services: jobs, helpers, the agent.

  /**
   * A creation that Dokploy did not answer in time, or answered with 502, 503 or 504, may have taken place unseen: after
   * a wait, the service is looked for by its name, and taken if Pitrus created it. Not found, the creation fails as it
   * came: it is never made again here, since one still on its way would then make a second service; a step resumed
   * looks first, then creates.
   */
  async #createdUnseen<T extends { readonly description?: string | undefined }>(
    error: unknown,
    find: () => Promise<T | undefined>,
  ): Promise<T> {
    if (!passingFailure(error)) throw error;
    this.#options.log?.(`${error.message}; looking whether the service was created.`);
    await this.#options.sleep(this.#options.timings.pollMs);
    const found = await find();
    if (found === undefined || !createdByPitrus(found.description)) throw error;
    return found;
  }

  async #upsertCompose(
    name: string,
    environmentId: string,
    serverId: string | undefined,
    rendered: RenderedService,
    onCreated: OnCreated,
  ): Promise<ComposeService> {
    const env = environmentText(rendered.environment);
    checkComposeSize(rendered.composeFile, env);
    let compose = await this.#read.composeByName(name);
    if (compose !== undefined && !createdByPitrus(compose.description)) {
      throw new Error("A service with a Pitrus name was not created by Pitrus.");
    }
    compose ??= await createdOneAtATime(
      this.#options.dokploy,
      async () => {
        let composeId: unknown;
        try {
          const answer = await this.#client.post("compose.create", {
            name,
            appName: appNameFor(name),
            description: CREATED_MARK,
            environmentId,
            composeType: "docker-compose",
            ...(serverId === undefined ? {} : { serverId }),
          });
          composeId = typeof answer === "object" && answer !== null && "composeId" in answer ? answer.composeId : "";
        } catch (error) {
          composeId = (await this.#createdUnseen(error, () => this.#read.composeByName(name))).composeId;
        }
        if (typeof composeId === "string" && composeId !== "") {
          await onCreated?.(createdReference({ kind: "compose", id: composeId, name }));
        }
        const read = typeof composeId === "string" ? await this.#read.compose(composeId) : "gone";
        if (read === "hidden") throw new CreatedServiceHidden(name);
        if (typeof read === "string") {
          throw new Error("The created compose service cannot be read back.");
        }
        return read;
      },
      this.#options.creationLock,
    );
    if (compose.composeFile !== rendered.composeFile || compose.env !== env) {
      await this.#client.post("compose.update", {
        composeId: compose.composeId,
        sourceType: "raw",
        composeType: "docker-compose",
        composeFile: rendered.composeFile,
        env,
      });
    }
    return compose;
  }

  /** Deploys a compose service and waits for the deployment, which Dokploy runs from a queue. */
  async #deployCompose(compose: ComposeService, description: string): Promise<void> {
    const before = await this.#deploymentsOf(compose);
    await this.#client.post("compose.deploy", { composeId: compose.composeId, title: JOB_TITLE, description });
    const status = await this.#endOfDeployment(compose, before);
    if (status === undefined) throw new Error("The deployment of a compose service did not end in time.");
    if (status !== "done") throw new Error(`The deployment of a compose service ended with ${status}.`);
  }

  async #deploymentsOf(compose: ComposeService): Promise<ReadonlySet<string>> {
    return new Set((await this.#read.deployments(compose.composeId)).map((item) => item.deploymentId));
  }

  /** The status the deployment asked for ends with, or `undefined` if it did not end in time. */
  async #endOfDeployment(compose: ComposeService, before: ReadonlySet<string>): Promise<string | undefined> {
    const { deployMs, pollMs } = this.#options.timings;
    const deadline = this.#options.now() + deployMs;
    for (;;) {
      await this.#options.sleep(pollMs);
      // Dokploy keeps a limited number of deployments: the new one is the one not there before.
      const latest = (await this.#read.deployments(compose.composeId)).find((item) => !before.has(item.deploymentId));
      if (latest !== undefined && latest.status !== "running") return latest.status;
      if (this.#options.now() > deadline) return undefined;
    }
  }

  /**
   * The compose service whose container this process runs in, among those the key sees. Docker names a container's host
   * after the start of its identifier, which Dokploy lists: no name is guessed, and another Pitrus on the same Dokploy
   * is never taken for this one. The services that name the image are looked at first, since each look asks the Docker
   * of its server.
   */
  async #ownService(container: string, repository: string): Promise<ComposeService | undefined> {
    if (container.length < SHORT_CONTAINER_ID) return undefined;
    const runsThis = async (compose: ComposeService) =>
      (await this.#read.containers(compose)).some(
        ({ containerId: id }) =>
          id.length >= SHORT_CONTAINER_ID && (id.startsWith(container) || container.startsWith(id)),
      );
    const others: ComposeService[] = [];
    for (const item of (await this.#read.list()).compose) {
      const compose = await this.#read.compose(item.id);
      // Its agents and its jobs are other programs.
      if (typeof compose === "string" || createdByPitrus(compose.description)) continue;
      if (!compose.composeFile.includes(repository)) others.push(compose);
      else if (await runsThis(compose)) return compose;
    }
    for (const compose of others) {
      if (await runsThis(compose)) return compose;
    }
    return undefined;
  }

  /** How the deployment that replaces this process ended, for as long as it is there to see it. */
  async #endOfOwnUpdate(former: ComposeService, written: string, before: ReadonlySet<string>): Promise<OwnImageEnd> {
    const status = await this.#endOfDeployment(former, before);
    if (status === undefined) return "late";
    if (status === "done") return "deployed";
    await this.#putBack(former, written);
    return "failed";
  }

  /** Gives a service the compose file it had, unless someone changed it since: a later deployment then changes nothing. */
  async #putBack(former: ComposeService, written: string): Promise<void> {
    const now = await this.#read.compose(former.composeId);
    if (typeof now === "string" || now.composeFile !== written) return;
    await this.#client.post("compose.update", { composeId: former.composeId, composeFile: former.composeFile });
  }

  /**
   * A deletion of a job or of the agent, on the server the step names (the panel's own as `undefined`): a service of
   * that name on another server is not the one the step means, and blocks it.
   */
  async #observeDeletion(name: ResourceName, serverId: string | undefined): Promise<Observation> {
    const compose = await this.#read.composeByName(name);
    if (compose !== undefined) {
      if (compose.serverId !== serverId) return blocked("name-taken", compose.name);
      return createdByPitrus(compose.description)
        ? pending(["delete"])
        : blocked("not-created-by-pitrus", compose.name);
    }
    const helper = fitsDerived(name, "volume") ? await this.#read.composeByName(volumeHelperName(name)) : undefined;
    if (helper !== undefined && createdByPitrus(helper.description)) {
      return helper.serverId === serverId ? pending(["delete"]) : blocked("name-taken", helper.name);
    }
    await this.#checkNothingLeft(name, serverId);
    return { state: "done", outcome: {} };
  }

  /**
   * Fails if containers of a deleted compose service are left. Dokploy deletes the service before it removes its
   * containers, and ignores a failure to remove them: a step interrupted between the two finds the service gone, and
   * looks for its containers by the start of their name, the `appName` Pitrus gave and the 6 characters Dokploy added,
   * leaving out those of the services the key sees whose name extends this one. It looks on the server the step names,
   * the service's own, which the plan knows even once the service is gone; a remote server whose Docker Dokploy does
   * not reach fails the check (`#reached`).
   */
  async #checkNothingLeft(name: string, serverId: string | undefined): Promise<void> {
    const base = appNameFor(name);
    const others = (await this.#read.composesStartingWith(`${name}-`)).map((item) => `${item.appName}-`);
    const suffixed = new RegExp(`^${base}-[A-Za-z0-9]{6}-`, "u");
    const found = await this.#reached(serverId, await this.#read.containersStartingWith(`${base}-`, serverId));
    const left = found.filter(
      (container) => suffixed.test(container.name) && !others.some((prefix) => container.name.startsWith(prefix)),
    );
    if (left.length > 0) {
      throw new Error("Containers of a deleted compose service are left: remove them in Dokploy, then resume.");
    }
  }

  /**
   * The containers a route listed on a server, once it is sure Dokploy reached that server: an empty list of a remote
   * server holds only if the server's sentinel shows (`DokployReader.reaches`). Fails, closed, otherwise: a server out
   * of reach is never taken for one where nothing is left, nor for one where a job's containers are gone. The panel's
   * own Docker is read without SSH.
   */
  async #reached(serverId: string | undefined, containers: Container[]): Promise<Container[]> {
    if (containers.length > 0 || serverId === undefined || (await this.#read.reaches(serverId))) return containers;
    throw new Error(
      `Dokploy did not reach the Docker of the server ${serverId}, which Pitrus must read to go on: bring the server ` +
        "back, then resume.",
    );
  }

  /**
   * Deletes a compose service Pitrus created, with its variables, its deployments and, if asked, the volumes of its
   * compose project: never an external volume, such as a database's data volume (docs/adr/0014-dokploy-adapter.md).
   * Dokploy deletes the service first and ignores a failure to remove its containers: the adapter checks they are gone.
   * A job's volume helper, left by an interrupted step, goes with it. A step's deletion names the service's server
   * (`on`): a service of that name elsewhere is not deleted.
   */
  async #deleteCompose(
    name: string,
    deleteVolumes: boolean,
    on?: { readonly serverId: string | undefined },
  ): Promise<void> {
    const compose = await this.#read.composeByName(name);
    if (compose !== undefined) {
      if (!createdByPitrus(compose.description)) {
        throw new Error("Pitrus deletes only the services it created.");
      }
      if (on !== undefined && compose.serverId !== on.serverId) {
        throw new Error("The service of that name is on another server than the step's: it is not deleted.");
      }
      await this.#client.post(
        "compose.delete",
        { composeId: compose.composeId, deleteVolumes },
        this.#options.timings.deployMs,
      );
      if ((await this.#reached(compose.serverId, await this.#read.containers(compose))).length > 0) {
        throw new Error("The compose service is deleted, but some of its containers are left.");
      }
    }
    if (deleteVolumes && fitsDerived(name, "volume")) {
      await this.#deleteCompose(volumeHelperName(name), false, on);
    }
  }

  // The agent.

  /** The environment of the agent's service: the place it is given, or the adapter's option. */
  #agentEnvironment(agent: AgentDefinition): string {
    const environment = agent.placeRef ?? this.#options.agentEnvironment;
    if (environment === undefined) {
      throw new Error("The agent was given no place, and the adapter no environment for it.");
    }
    return environment;
  }

  async #observeAgent(agent: AgentDefinition): Promise<Observation> {
    const rendered = renderAgent(agent.image, agent.settings);
    const env = environmentText(rendered.environment);
    const compose = await this.#read.composeByName(agent.name);
    if (compose === undefined) {
      return pending(["create", "settings", "redeploy"]);
    }
    if (!createdByPitrus(compose.description)) {
      return blocked("name-taken", compose.name);
    }
    // An agent of that name on another server or in another place is not this one: moving it would leave its spool,
    // what it has not stored yet, behind.
    if (compose.serverId !== serverIdOf(agent.server) || compose.environmentId !== this.#agentEnvironment(agent)) {
      return blocked("name-taken", compose.name);
    }
    const remaining: StepPart[] = [];
    if (compose.composeFile !== rendered.composeFile || compose.env !== env) {
      remaining.push("settings");
    }
    const lastDone = (await this.#read.deployments(compose.composeId)).find((item) => item.status === "done");
    if (remaining.length > 0 || lastDone?.description !== `${SETTINGS_DIGEST}${settingsDigest(rendered, env)}`) {
      remaining.push("redeploy");
    }
    return remaining.length === 0 ? { state: "done", outcome: {} } : pending(remaining);
  }

  async #applyAgent(agent: AgentDefinition, remains: (part: StepPart) => boolean, onCreated: OnCreated): Promise<void> {
    const rendered = renderAgent(agent.image, agent.settings);
    const env = environmentText(rendered.environment);
    const serverId = serverIdOf(agent.server);
    let compose = await this.#read.composeByName(agent.name);
    if (compose === undefined || remains("create") || remains("settings")) {
      compose = await this.#upsertCompose(
        agent.name,
        compose?.environmentId ?? this.#agentEnvironment(agent),
        compose?.serverId ?? serverId,
        rendered,
        onCreated,
      );
    }
    if (remains("redeploy")) {
      await this.#deployCompose(compose, `${SETTINGS_DIGEST}${settingsDigest(rendered, env)}`);
    }
  }
}
