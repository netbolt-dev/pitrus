// The agent's settings: its environment variables, which the interface writes before it redeploys the agent, the only
// channel from the interface to the agent (architecture, section 4.2; docs/adr/0017). The schema is versioned by
// PITRUS_AGENT_SETTINGS_VERSION and checked whole at start-up: an error lists every variable that is wrong, by name
// and by what is wrong, and never repeats a value.

import {
  AGENT_DELAYS,
  agentId,
  type AgentId,
  ALERT_FORMATS,
  type AlertFormat,
  type BackupSchedule,
  databaseId,
  type DatabaseId,
  type Delays,
  parsePublicKey,
  type PublicKey,
  readDelays,
  Secret,
  SigningKey,
  DEFAULT_BACKUP_SCHEDULE,
} from "@pitrus/core";

/** The version of the schema of the settings this agent reads. */
export const SETTINGS_VERSION = "1";

/** How a database is reached and kept. */
export interface DatabaseSettings {
  readonly id: DatabaseId;
  /** The database's name, as the person knows it, recorded in the index of each chain. */
  readonly name?: string;
  /** The neutral name of the engine the database runs. */
  readonly engine: string;
  readonly host: string;
  readonly port: number;
  /** The replication account, and its password. */
  readonly account: string;
  readonly password: Secret;
  /** The platform that runs the database and its identifier there, opaque. */
  readonly platform?: { readonly name: string; readonly id: string };
  readonly schedule: BackupSchedule;
  /**
   * A directive: a full backup, asked for once per value. The agent remembers the last value it honoured, so that a
   * restart does not take it again.
   */
  readonly fullBackupRequest?: string;
  /** The database is abandoned: the agent releases what it holds in it, closes its chains and stops capturing. */
  readonly abandoned: boolean;
}

/** The object storage the repository lives in. */
export interface StorageSettings {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly accessKey: Secret;
  readonly secretKey: Secret;
  readonly pathStyle: boolean;
  /** Whether each object is tagged with its place, for lifecycle rules (docs/adr/0010). */
  readonly tagPlaces: boolean;
  /**
   * Whether the agent deletes the stale uploads of the current segment and the keys of its states it superseded
   * (docs/adr/0061); off when its key cannot delete.
   */
  readonly deleteStaleUploads: boolean;
}

/** Every setting of the agent. */
export interface AgentSettings {
  readonly agent: AgentId;
  readonly signingKey: SigningKey;
  /** The master public key, which seals each chain's private key. */
  readonly masterKey: PublicKey;
  /** The agent's volume: its local state, the segments waiting for upload, the engine's spool. */
  readonly dataPath: string;
  readonly storage: StorageSettings;
  /** Where the heartbeat goes: an address of a service that alerts when it stops coming. */
  readonly heartbeatUrl?: Secret;
  /** Where the alerts go: an address that receives a JSON document by POST. */
  readonly alertUrl?: Secret;
  /** The shape of the channel at the alert address: a Discord or Slack webhook, or plain JSON. */
  readonly alertFormat: AlertFormat;
  readonly databases: readonly DatabaseSettings[];
  /** The delays of its monitoring, production's unless set (docs/adr/0031). */
  readonly delays: Delays<typeof AGENT_DELAYS>;
  /** Every secret of the settings, for the log to scrub. */
  readonly secrets: readonly Secret[];
}

/** The settings are wrong: the message lists every problem, by variable. */
export class SettingsError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The agent's settings are wrong:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    this.name = "SettingsError";
  }
}

const DURATION = /^(\d+)(ms|s|m|h|d)$/u;
const UNIT_MS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Reads a duration such as `90s`, `15m`, `6h` or `7d`, in milliseconds; undefined if it is not one. */
export function parseDuration(text: string): number | undefined {
  const match = DURATION.exec(text.trim());
  if (match?.[1] === undefined || match[2] === undefined) {
    return undefined;
  }
  const value = Number(match[1]) * (UNIT_MS[match[2]] ?? 0);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** The variable that holds the password of a database: `PITRUS_DATABASE_PASSWORD_<ID>`, hyphens as underscores. */
export function passwordVariable(database: string): string {
  return `PITRUS_DATABASE_PASSWORD_${database.toUpperCase().replaceAll("-", "_")}`;
}

type Environment = Readonly<Record<string, string | undefined>>;

class Reader {
  readonly problems: string[] = [];

  constructor(private readonly environment: Environment) {}

  optional(name: string): string | undefined {
    const value = this.environment[name];
    return value === undefined || value.trim() === "" ? undefined : value.trim();
  }

  required(name: string): string {
    const value = this.optional(name);
    if (value === undefined) {
      this.problems.push(`${name} is missing.`);
      return "";
    }
    return value;
  }

  secret(name: string, required: boolean): Secret | undefined {
    const value = this.environment[name];
    if (value === undefined || value === "") {
      if (required) {
        this.problems.push(`${name} is missing.`);
      }
      return undefined;
    }
    return Secret.of(value);
  }

  boolean(name: string, fallback: boolean): boolean {
    const value = this.optional(name);
    if (value === undefined) {
      return fallback;
    }
    if (value !== "true" && value !== "false") {
      this.problems.push(`${name} is true or false.`);
      return fallback;
    }
    return value === "true";
  }

  parsed<T>(name: string, value: string, parse: (text: string) => T, what: string): T | undefined {
    try {
      return parse(value);
    } catch {
      this.problems.push(`${name} is not ${what}.`);
      return undefined;
    }
  }

  duration(name: string, value: string | undefined, fallback?: number): number | undefined {
    if (value === undefined) {
      return fallback;
    }
    const parsed = parseDuration(value);
    if (parsed === undefined) {
      this.problems.push(`${name} is not a duration such as 15m, 6h or 7d.`);
    }
    return parsed ?? fallback;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const DATABASE_FIELDS = new Set([
  "id",
  "name",
  "engine",
  "host",
  "port",
  "account",
  "platform",
  "schedule",
  "fullBackupRequest",
  "abandoned",
]);
const SCHEDULE_FIELDS = new Set(["fullEvery", "incrementalEvery", "maxLogBytes"]);
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/u;

function readSchedule(reader: Reader, where: string, value: unknown, fallback: BackupSchedule): BackupSchedule {
  if (value === undefined) {
    return fallback;
  }
  if (!isRecord(value)) {
    reader.problems.push(`${where}.schedule is an object.`);
    return fallback;
  }
  for (const field of Object.keys(value)) {
    if (!SCHEDULE_FIELDS.has(field))
      reader.problems.push(`${where}.schedule has a field it does not define: ${field}.`);
  }
  const text = (field: string): string | undefined => {
    const item = value[field];
    if (item === undefined) return undefined;
    if (typeof item !== "string") {
      reader.problems.push(`${where}.schedule.${field} is a duration such as 6h or 7d.`);
      return undefined;
    }
    return item;
  };
  const fullEvery = reader.duration(`${where}.schedule.fullEvery`, text("fullEvery"), fallback.fullEvery) ?? 0;
  const incrementalEvery = reader.duration(
    `${where}.schedule.incrementalEvery`,
    text("incrementalEvery"),
    fallback.incrementalEvery,
  );
  let maxLogBytes = fallback.maxLogBytes;
  if (value.maxLogBytes !== undefined) {
    if (typeof value.maxLogBytes === "number" && Number.isSafeInteger(value.maxLogBytes) && value.maxLogBytes > 0) {
      maxLogBytes = value.maxLogBytes;
    } else {
      reader.problems.push(`${where}.schedule.maxLogBytes is a positive whole number of bytes.`);
    }
  }
  return {
    fullEvery,
    ...(incrementalEvery === undefined ? {} : { incrementalEvery }),
    ...(maxLogBytes === undefined ? {} : { maxLogBytes }),
  };
}

function readDatabase(
  reader: Reader,
  environment: Environment,
  index: number,
  value: unknown,
  schedule: BackupSchedule,
): DatabaseSettings | undefined {
  const where = `PITRUS_DATABASES[${String(index)}]`;
  if (!isRecord(value)) {
    reader.problems.push(`${where} is an object.`);
    return undefined;
  }
  for (const field of Object.keys(value)) {
    if (!DATABASE_FIELDS.has(field)) reader.problems.push(`${where} has a field it does not define: ${field}.`);
  }
  const before = reader.problems.length;
  const text = (field: string, required: boolean): string | undefined => {
    const item = value[field];
    if (item === undefined && !required) return undefined;
    if (typeof item !== "string" || item.length === 0) {
      reader.problems.push(`${where}.${field} is a text that is not empty.`);
      return undefined;
    }
    return item;
  };
  const idText = text("id", true);
  const id = idText === undefined ? undefined : reader.parsed(`${where}.id`, idText, databaseId, "a database ID");
  const name = text("name", false);
  const engine = text("engine", true);
  const host = text("host", true);
  if (host !== undefined && !HOST.test(host)) {
    reader.problems.push(`${where}.host is a host name.`);
  }
  const port = value.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    reader.problems.push(`${where}.port is a port number.`);
  }
  const account = text("account", true);
  let platform: { name: string; id: string } | undefined;
  if (value.platform !== undefined) {
    const given = value.platform;
    if (isRecord(given) && typeof given.name === "string" && typeof given.id === "string") {
      platform = { name: given.name, id: given.id };
    } else {
      reader.problems.push(`${where}.platform is an object with a name and an id.`);
    }
  }
  const fullBackupRequest = text("fullBackupRequest", false);
  if (value.abandoned !== undefined && typeof value.abandoned !== "boolean") {
    reader.problems.push(`${where}.abandoned is true or false.`);
  }
  const passwordName = id === undefined ? undefined : passwordVariable(id);
  const passwordValue = passwordName === undefined ? undefined : environment[passwordName];
  if (passwordName !== undefined && (passwordValue === undefined || passwordValue === "")) {
    reader.problems.push(`${passwordName} is missing.`);
  }
  const databaseSchedule = readSchedule(reader, where, value.schedule, schedule);
  if (reader.problems.length > before || id === undefined || passwordValue === undefined) {
    return undefined;
  }
  return {
    id,
    ...(name === undefined ? {} : { name }),
    engine: engine ?? "",
    host: host ?? "",
    port: port as number,
    account: account ?? "",
    password: Secret.of(passwordValue),
    ...(platform === undefined ? {} : { platform }),
    schedule: databaseSchedule,
    ...(fullBackupRequest === undefined ? {} : { fullBackupRequest }),
    abandoned: value.abandoned === true,
  };
}

/** Reads the settings of the object storage, the problems found pushed to the reader's. */
function readStorage(reader: Reader): StorageSettings {
  const prefix = reader.optional("PITRUS_S3_PREFIX") ?? "";
  if (prefix !== "" && (!prefix.endsWith("/") || prefix.startsWith("/"))) {
    reader.problems.push("PITRUS_S3_PREFIX is empty or a folder that ends with / and does not start with one.");
  }
  const accessKey = reader.secret("PITRUS_S3_ACCESS_KEY", true);
  const secretKey = reader.secret("PITRUS_S3_SECRET_KEY", true);
  const storage: StorageSettings = {
    endpoint: reader.required("PITRUS_S3_ENDPOINT"),
    region: reader.required("PITRUS_S3_REGION"),
    bucket: reader.required("PITRUS_S3_BUCKET"),
    prefix,
    accessKey: accessKey ?? Secret.of(""),
    secretKey: secretKey ?? Secret.of(""),
    pathStyle: reader.boolean("PITRUS_S3_PATH_STYLE", true),
    tagPlaces: reader.boolean("PITRUS_S3_TAG_PLACES", false),
    deleteStaleUploads: reader.boolean("PITRUS_S3_DELETE_STALE_UPLOADS", true),
  };
  if (storage.endpoint !== "" && !/^https?:\/\/[^\s]+$/u.test(storage.endpoint)) {
    reader.problems.push("PITRUS_S3_ENDPOINT is an http or https address.");
  }
  return storage;
}

/**
 * Reads and checks only the settings of the object storage, as a task of a job on the agent's image reads them.
 *
 * @throws {SettingsError} With every problem found, by variable, without any value.
 */
export function readStorageSettings(environment: Environment): StorageSettings {
  const reader = new Reader(environment);
  const storage = readStorage(reader);
  if (reader.problems.length > 0) throw new SettingsError(reader.problems);
  return storage;
}

/**
 * Reads and checks the agent's settings from its environment.
 *
 * @throws {SettingsError} With every problem found, by variable, without any value.
 */
export function readSettings(environment: Environment, engines: readonly string[]): AgentSettings {
  const reader = new Reader(environment);
  const version = reader.optional("PITRUS_AGENT_SETTINGS_VERSION");
  if (version === undefined) {
    reader.problems.push("PITRUS_AGENT_SETTINGS_VERSION is missing.");
  } else if (version !== SETTINGS_VERSION) {
    throw new SettingsError([
      `PITRUS_AGENT_SETTINGS_VERSION names a schema this agent does not read: it reads version ${SETTINGS_VERSION}.`,
    ]);
  }
  const agentText = reader.required("PITRUS_AGENT_ID");
  const agent = agentText === "" ? undefined : reader.parsed("PITRUS_AGENT_ID", agentText, agentId, "an agent ID");
  const signingSecret = reader.secret("PITRUS_AGENT_SIGNING_KEY", true);
  const signingKey =
    signingSecret === undefined
      ? undefined
      : reader.parsed("PITRUS_AGENT_SIGNING_KEY", "", () => SigningKey.parse(signingSecret), "a signing key");
  const masterText = reader.required("PITRUS_MASTER_PUBLIC_KEY");
  const masterKey =
    masterText === ""
      ? undefined
      : reader.parsed("PITRUS_MASTER_PUBLIC_KEY", masterText, parsePublicKey, "a hybrid public key");
  const dataPath = reader.optional("PITRUS_DATA_PATH") ?? "/var/lib/pitrus-agent";
  if (!dataPath.startsWith("/")) {
    reader.problems.push("PITRUS_DATA_PATH is an absolute path.");
  }

  const storage = readStorage(reader);
  const heartbeatUrl = reader.secret("PITRUS_HEARTBEAT_URL", false);
  const alertUrl = reader.secret("PITRUS_ALERT_URL", false);
  const alertFormatText = reader.optional("PITRUS_ALERT_FORMAT") ?? "json";
  const alertFormat = (ALERT_FORMATS as readonly string[]).includes(alertFormatText)
    ? (alertFormatText as AlertFormat)
    : "json";
  if (alertFormat !== alertFormatText) {
    reader.problems.push(`PITRUS_ALERT_FORMAT is one of ${ALERT_FORMATS.join(", ")}.`);
  }
  for (const [name, secret] of [
    ["PITRUS_HEARTBEAT_URL", heartbeatUrl],
    ["PITRUS_ALERT_URL", alertUrl],
  ] as const) {
    if (secret !== undefined && secret.reveal() !== "" && !/^https?:\/\/[^\s]+$/u.test(secret.reveal())) {
      reader.problems.push(`${name} is an http or https address.`);
    }
  }

  const fullEvery = reader.duration(
    "PITRUS_FULL_BACKUP_EVERY",
    reader.optional("PITRUS_FULL_BACKUP_EVERY"),
    DEFAULT_BACKUP_SCHEDULE.fullEvery,
  );
  const incrementalEvery = reader.duration(
    "PITRUS_INCREMENTAL_BACKUP_EVERY",
    reader.optional("PITRUS_INCREMENTAL_BACKUP_EVERY"),
    DEFAULT_BACKUP_SCHEDULE.incrementalEvery,
  );
  const maxLogText = reader.optional("PITRUS_MAX_LOG_BYTES");
  let maxLogBytes: number | undefined;
  if (maxLogText !== undefined) {
    maxLogBytes = Number(maxLogText);
    if (!/^\d+$/u.test(maxLogText) || !Number.isSafeInteger(maxLogBytes) || maxLogBytes <= 0) {
      reader.problems.push("PITRUS_MAX_LOG_BYTES is a positive whole number of bytes.");
      maxLogBytes = undefined;
    }
  }
  const schedule: BackupSchedule = {
    fullEvery: fullEvery ?? DEFAULT_BACKUP_SCHEDULE.fullEvery,
    ...(incrementalEvery === undefined ? {} : { incrementalEvery }),
    ...(maxLogBytes === undefined ? {} : { maxLogBytes }),
  };

  const databases: DatabaseSettings[] = [];
  const list = reader.optional("PITRUS_DATABASES");
  if (list !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(list);
    } catch {
      reader.problems.push("PITRUS_DATABASES is not JSON.");
    }
    if (parsed !== undefined && !Array.isArray(parsed)) {
      reader.problems.push("PITRUS_DATABASES is a JSON array.");
    } else if (Array.isArray(parsed)) {
      parsed.forEach((item, index) => {
        const database = readDatabase(reader, environment, index, item, schedule);
        if (database === undefined) return;
        if (!engines.includes(database.engine)) {
          reader.problems.push(`PITRUS_DATABASES[${String(index)}].engine names an engine this agent does not run.`);
          return;
        }
        if (databases.some((other) => other.id === database.id)) {
          reader.problems.push(`PITRUS_DATABASES[${String(index)}].id is the ID of another database.`);
          return;
        }
        databases.push(database);
      });
    }
  }

  // The delays of the monitoring, a block of their own (docs/adr/0031).
  const delays = readDelays(AGENT_DELAYS, environment);
  reader.problems.push(...delays.problems);

  if (reader.problems.length > 0 || agent === undefined || signingKey === undefined || masterKey === undefined) {
    throw new SettingsError(reader.problems.length > 0 ? reader.problems : ["The settings are incomplete."]);
  }
  const secrets = [
    signingKey.toText(),
    storage.accessKey,
    storage.secretKey,
    ...(heartbeatUrl === undefined ? [] : [heartbeatUrl]),
    ...(alertUrl === undefined ? [] : [alertUrl]),
    ...databases.map((database) => database.password),
  ];
  return {
    agent,
    signingKey,
    masterKey,
    dataPath,
    storage,
    ...(heartbeatUrl === undefined ? {} : { heartbeatUrl }),
    ...(alertUrl === undefined ? {} : { alertUrl }),
    alertFormat,
    databases,
    delays: delays.delays,
    secrets,
  };
}
