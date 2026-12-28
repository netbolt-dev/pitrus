// `pitrus-agent restore-fetch`: the task of a restore job that downloads what the restore reads into the work volume
// (docs/adr/0021). It first reads the restore's inputs from the repository (docs/adr/0040), checked against the size
// and the digest its settings carry, and refuses any other content: they list the objects and the engine's files.
// It checks each object's size before it reads any of it and its digest as it streams, against what the inputs
// record, and decrypts it with the key of the chain it was encrypted for. The objects of one file, a segment uploaded
// in pieces (docs/adr/0060), follow each other, those after the first marked `append`, and are decrypted end to end
// into it. A file takes its name only once it is whole and, for an object, verified to its end: a file of the work
// volume under its name is whole and checked, and one left half-written by a stopped task is never read.

import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";

import {
  ageStreamEncryption,
  decryptVerifiedObject,
  type FetchedObject,
  type ObjectRecord,
  type ObjectStorage,
  openVerifiedObject,
  parseDigest,
  PrivateKey,
  RepositoryError,
  RESTORE_FETCH_VARIABLES,
  Secret,
  type StreamEncryption,
  type WorkFile,
} from "@pitrus/core";
import { S3ObjectStorage } from "@pitrus/storage-s3";

import { errorText, Logger } from "./log.js";
import { readStorageSettings, SettingsError, type StorageSettings } from "./settings.js";

type Environment = Readonly<Record<string, string | undefined>>;

/** What the task reads from its environment. */
interface FetchSettings {
  /** The restore's inputs in the repository, with the size and the digest they must have. */
  readonly inputs: ObjectRecord;
  readonly keys: ReadonlyMap<string, PrivateKey>;
  readonly workPath: string;
  readonly storage: StorageSettings;
}

/** What the restore's inputs give the task, checked. */
interface FetchInputs {
  readonly objects: readonly FetchedObject[];
  readonly files: readonly WorkFile[];
}

/**
 * The largest inputs the task reads: they are held whole in memory. A restore of tens of thousands of objects writes a
 * few megabytes.
 */
const MAX_INPUTS_BYTES = 256 * 1024 * 1024;

/** A file name of the work volume: one level, that the engine's scripts read as it is. */
const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
/** The suffix of a file being written. */
const PARTIAL = ".partial";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsed(text: string | undefined, name: string, problems: string[]): unknown {
  if (text === undefined || text === "") {
    problems.push(`${name} is missing.`);
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    problems.push(`${name} is not JSON.`);
    return undefined;
  }
}

function readObjects(value: unknown, problems: string[]): FetchedObject[] {
  const name = "The inputs' objects";
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(`${name} is a JSON array of the objects to download.`);
    return [];
  }
  const objects: FetchedObject[] = [];
  value.forEach((item: unknown, index) => {
    const where = `${name}[${String(index)}]`;
    const before = problems.length;
    if (!isRecord(item)) {
      problems.push(`${where} is not an object.`);
      return;
    }
    const { file, append, key, size, digest, encryptedWith } = item;
    if (typeof file !== "string" || !FILE_NAME.test(file)) {
      problems.push(`${where}.file is not a file name of the work volume.`);
    } else if (append !== undefined && append !== true) {
      problems.push(`${where}.append is true, or absent.`);
    } else if (append === true && objects.at(-1)?.file !== file) {
      problems.push(`${where}.append follows no object of the same file.`);
    } else if (append === undefined && objects.some((other) => other.file === file)) {
      problems.push(`${where}.file names the file of another object.`);
    }
    if (typeof key !== "string" || key === "") problems.push(`${where}.key is missing.`);
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
      problems.push(`${where}.size is not a number of bytes.`);
    }
    if (typeof digest !== "string") {
      problems.push(`${where}.digest is missing.`);
    } else {
      try {
        parseDigest(digest);
      } catch {
        problems.push(`${where}.digest is not a digest.`);
      }
    }
    if (typeof encryptedWith !== "string" || encryptedWith === "") problems.push(`${where}.encryptedWith is missing.`);
    if (problems.length === before) {
      objects.push(item as unknown as FetchedObject);
    }
  });
  return objects;
}

function readKeys(value: unknown, problems: string[]): Map<string, PrivateKey> {
  const name = RESTORE_FETCH_VARIABLES.chainKeys;
  const keys = new Map<string, PrivateKey>();
  if (value === undefined) return keys;
  if (!isRecord(value)) {
    problems.push(`${name} is a JSON object of the chain keys, by chain.`);
    return keys;
  }
  // The chains are not named: their identifiers are not secret, but a problem names only the variable.
  for (const [chain, text] of Object.entries(value)) {
    try {
      if (typeof text !== "string") throw new Error("Not a text.");
      keys.set(chain, PrivateKey.parse(text));
    } catch {
      problems.push(`${name} holds a value that is not a chain's private key.`);
      return keys;
    }
  }
  return keys;
}

function readFiles(value: unknown, objects: readonly FetchedObject[], problems: string[]): WorkFile[] {
  const name = "The inputs' files";
  if (!Array.isArray(value)) {
    problems.push(`${name} are not a JSON array.`);
    return [];
  }
  const files: WorkFile[] = [];
  value.forEach((item: unknown, index) => {
    const where = `${name}[${String(index)}]`;
    if (!isRecord(item) || typeof item.name !== "string" || typeof item.content !== "string") {
      problems.push(`${where} is not a file with its name and its content.`);
    } else if (!FILE_NAME.test(item.name)) {
      problems.push(`${where}.name is not a file name of the work volume.`);
    } else if (files.some((other) => other.name === item.name) || objects.some((other) => other.file === item.name)) {
      problems.push(`${where}.name names another file.`);
    } else {
      files.push({ name: item.name, content: item.content });
    }
  });
  return files;
}

/** The record of the inputs from the task's variables; undefined, with a problem, where they lack. */
function readInputsRecord(environment: Environment, problems: string[]): ObjectRecord | undefined {
  const before = problems.length;
  const key = environment[RESTORE_FETCH_VARIABLES.inputsKey] ?? "";
  if (key === "") problems.push(`${RESTORE_FETCH_VARIABLES.inputsKey} is missing.`);
  const sizeText = environment[RESTORE_FETCH_VARIABLES.inputsSize] ?? "";
  const size = /^[0-9]{1,12}$/u.test(sizeText) ? Number(sizeText) : Number.NaN;
  if (!(size > 0 && size <= MAX_INPUTS_BYTES)) {
    problems.push(`${RESTORE_FETCH_VARIABLES.inputsSize} is not a size of the inputs the task reads.`);
  }
  let digest: ObjectRecord["digest"] | undefined;
  try {
    digest = parseDigest(environment[RESTORE_FETCH_VARIABLES.inputsDigest] ?? "");
  } catch {
    problems.push(`${RESTORE_FETCH_VARIABLES.inputsDigest} is not a digest.`);
  }
  return problems.length > before || digest === undefined ? undefined : { key, size, digest };
}

/**
 * Reads and checks the task's settings.
 *
 * @throws {SettingsError} With every problem found, by variable, without any value.
 */
export function readFetchSettings(environment: Environment): FetchSettings {
  const problems: string[] = [];
  let storage: StorageSettings | undefined;
  try {
    storage = readStorageSettings(environment);
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    problems.push(...error.problems);
  }
  const inputs = readInputsRecord(environment, problems);
  const keys = readKeys(
    parsed(environment[RESTORE_FETCH_VARIABLES.chainKeys], RESTORE_FETCH_VARIABLES.chainKeys, problems),
    problems,
  );
  const workPath = environment[RESTORE_FETCH_VARIABLES.workPath] ?? "";
  if (!workPath.startsWith("/") || workPath.split("/").some((part) => part === "." || part === "..")) {
    problems.push(`${RESTORE_FETCH_VARIABLES.workPath} is not an absolute path.`);
  }
  if (problems.length > 0 || storage === undefined || inputs === undefined) {
    throw new SettingsError(problems.length > 0 ? problems : ["The settings are incomplete."]);
  }
  return { inputs, keys, workPath, storage };
}

/**
 * Reads the restore's inputs whole, checked against the size and the digest of the settings: the job's definition is
 * what the task trusts, and any other content of the object is refused before a byte of it is parsed.
 *
 * @throws {RepositoryError} If the object is missing, or differs from its record.
 */
async function readInputsBytes(storage: ObjectStorage, record: ObjectRecord): Promise<Uint8Array> {
  const object = await openVerifiedObject(storage, record);
  const bytes = new Uint8Array(record.size);
  let offset = 0;
  const reader = object.content.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.set(value, offset);
    offset += value.length;
  }
  await object.verified;
  return bytes;
}

/**
 * Checks the inputs' content: the objects, the files, and a key for every chain an object is encrypted with.
 *
 * @throws {SettingsError} With every problem found, without any value.
 */
export function readFetchInputs(bytes: Uint8Array, keys: ReadonlyMap<string, PrivateKey>): FetchInputs {
  const problems: string[] = [];
  const document = parsed(new TextDecoder().decode(bytes), "The inputs", problems);
  let objects: FetchedObject[] = [];
  let files: WorkFile[] = [];
  if (document !== undefined) {
    if (!isRecord(document) || document.format !== 1 || document.type !== "restore-inputs") {
      problems.push("The inputs are not a restore's inputs of a format the task reads.");
    } else {
      objects = readObjects(document.objects, problems);
      files = readFiles(document.files, objects, problems);
    }
  }
  if (objects.some((object) => !keys.has(object.encryptedWith))) {
    problems.push(`${RESTORE_FETCH_VARIABLES.chainKeys} lacks the key of a chain an object is encrypted with.`);
  }
  if (problems.length > 0) throw new SettingsError(problems);
  return { objects, files };
}

/** Writes a file of the engine into the work volume, whole under its name or not at all. */
async function writeWorkFile(workPath: string, file: WorkFile): Promise<void> {
  const path = join(workPath, file.name);
  const partial = `${path}${PARTIAL}`;
  await rm(partial, { force: true });
  await writeFile(partial, file.content, { flag: "wx", mode: 0o600 });
  await rename(partial, path);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The objects of the inputs by file, in order: one, or the objects of a segment uploaded in pieces. */
function byFile(objects: readonly FetchedObject[]): FetchedObject[][] {
  const files: FetchedObject[][] = [];
  for (const object of objects) {
    const last = files.at(-1);
    if (object.append === true && last !== undefined) last.push(object);
    else files.push([object]);
  }
  return files;
}

/**
 * Downloads, checks and decrypts the objects of one file into it, end to end, unless an earlier run already did. The
 * file takes its name once the last object is verified to its end.
 */
async function fetchFile(
  storage: ObjectStorage,
  encryption: StreamEncryption,
  settings: FetchSettings,
  objects: readonly FetchedObject[],
): Promise<"fetched" | "already-there"> {
  const name = objects[0]?.file;
  if (name === undefined) throw new Error("A file has no object.");
  const path = join(settings.workPath, name);
  if (await exists(path)) return "already-there";
  const partial = `${path}${PARTIAL}`;
  await rm(partial, { force: true });
  try {
    for (const [position, object] of objects.entries()) {
      const key = settings.keys.get(object.encryptedWith);
      if (key === undefined) throw new Error("A chain key is missing.");
      const plaintext = await decryptVerifiedObject(
        storage,
        encryption,
        { key: object.key, size: object.size, digest: parseDigest(object.digest) },
        [key],
      );
      const file = Writable.toWeb(
        createWriteStream(partial, { flags: position === 0 ? "wx" : "a", mode: 0o600 }),
      ) as WritableStream<Uint8Array>;
      await plaintext.pipeTo(file);
    }
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  await rename(partial, path);
  return "fetched";
}

/** What the task takes besides its environment: for the tests, a storage and an encryption of their own. */
export interface FetchOptions {
  readonly storage?: ObjectStorage;
  readonly encryption?: StreamEncryption;
  readonly sink?: (line: string) => void;
}

/**
 * Runs the task; resolves with its exit code: 0 once every object is in the work volume, 1 when one could not be
 * fetched or did not verify, 2 when the settings are wrong. It writes nothing under a file's name for an object that
 * did not verify, and never logs a key, a password or a value of its settings.
 */
export async function restoreFetch(environment: Environment, options: FetchOptions = {}): Promise<number> {
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  let settings: FetchSettings;
  try {
    settings = readFetchSettings(environment);
  } catch (error) {
    new Logger(sink).error(error instanceof SettingsError ? error.message : "The settings could not be read.");
    return 2;
  }
  const { storage: s3 } = settings;
  const secrets = [
    s3.accessKey,
    s3.secretKey,
    ...[...settings.keys.values()].map((key) => Secret.of(key.reveal())),
    Secret.of(environment[RESTORE_FETCH_VARIABLES.chainKeys] ?? ""),
  ];
  const log = new Logger(sink, secrets);
  const storage =
    options.storage ??
    new S3ObjectStorage({
      endpoint: s3.endpoint,
      region: s3.region,
      bucket: s3.bucket,
      prefix: s3.prefix,
      accessKey: s3.accessKey,
      secretKey: s3.secretKey,
      pathStyle: s3.pathStyle,
    });
  const encryption = options.encryption ?? ageStreamEncryption;
  let inputs: FetchInputs;
  try {
    inputs = readFetchInputs(await readInputsBytes(storage, settings.inputs), settings.keys);
  } catch (error) {
    if (error instanceof SettingsError) {
      log.error(error.message);
      return 2;
    }
    // A repository error names the inputs' key and what failed in it: neither is secret.
    const fields =
      error instanceof RepositoryError ? { problem: error.kind, error: errorText(error) } : { error: errorText(error) };
    log.error("The restore's inputs could not be read, or differ from those its job names", fields);
    return 1;
  }
  try {
    await mkdir(settings.workPath, { recursive: true });
    for (const file of inputs.files) await writeWorkFile(settings.workPath, file);
  } catch (error) {
    log.error("The work volume cannot be written", { error: errorText(error) });
    return 1;
  }
  let bytes = 0;
  for (const objects of byFile(inputs.objects)) {
    const file = objects[0]?.file;
    try {
      const outcome = await fetchFile(storage, encryption, settings, objects);
      if (outcome === "fetched") bytes += objects.reduce((sum, object) => sum + object.size, 0);
      log.info(outcome === "fetched" ? "Fetched" : "Already fetched", {
        file,
        ...(objects.length > 1 ? { objects: objects.length } : {}),
      });
    } catch (error) {
      // A repository error names the object's key and what failed in it: neither is secret.
      const fields =
        error instanceof RepositoryError
          ? { file, problem: error.kind, error: errorText(error) }
          : { file, error: errorText(error) };
      log.error("An object of the restore could not be fetched, or did not verify", fields);
      return 1;
    }
  }
  log.info("Every object of the restore is in the work volume", {
    objects: inputs.objects.length,
    files: inputs.files.length,
    bytes,
  });
  return 0;
}
