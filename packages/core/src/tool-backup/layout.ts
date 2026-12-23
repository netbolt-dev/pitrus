// Where the tool backups live in a repository (docs/adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md):
// under the folder `interface/`, which no agent can take, one folder per interface signing key, with its certificate,
// then one folder per backup.
//
//   interface/<interface>/certificate
//   interface/<interface>/<backup>/key        the backup's private key, sealed to the master public key
//   interface/<interface>/<backup>/data       the tool data, encrypted to the backup's public key
//   interface/<interface>/<backup>/manifest   signed by the interface's key, written last

import { INTERFACE_FOLDER } from "../repository/layout.js";

declare const interfaceIdBrand: unique symbol;
declare const toolBackupIdBrand: unique symbol;

/** The identifier of an interface signing key, the folder of the tool backups it signs. */
export type InterfaceId = string & { readonly [interfaceIdBrand]: true };
/** The identifier of a tool backup: the time it started, in UTC, `YYYYMMDD-HHMMSS-mmm`. */
export type ToolBackupId = string & { readonly [toolBackupIdBrand]: true };

// As the other identifiers of the repository (layout.ts): lower-case letters, digits and single hyphens.
const IDENTIFIER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_IDENTIFIER_LENGTH = 63;
const BACKUP_PATTERN = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})$/u;

/**
 * Reads an interface identifier.
 *
 * @throws If it holds anything but lower-case letters, digits and single hyphens, or is longer than 63 characters.
 */
export function interfaceId(text: string): InterfaceId {
  if (!IDENTIFIER.test(text) || text.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `An interface identifier holds lower-case letters, digits and single hyphens, at most ${String(MAX_IDENTIFIER_LENGTH)} characters.`,
    );
  }
  return text as InterfaceId;
}

/** A new interface identifier, made at random: 20 letters and digits, about 100 bits. */
export function newInterfaceId(): InterfaceId {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return interfaceId(Array.from(bytes, (byte) => alphabet[byte & 31] ?? "a").join(""));
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0");
}

/** The identifier of a backup started at this instant. */
export function toolBackupIdAt(time: Date): ToolBackupId {
  if (Number.isNaN(time.getTime()) || time.getUTCFullYear() < 1000 || time.getUTCFullYear() > 9999) {
    throw new Error("A tool backup starts at a valid instant.");
  }
  return [
    `${pad(time.getUTCFullYear(), 4)}${pad(time.getUTCMonth() + 1, 2)}${pad(time.getUTCDate(), 2)}`,
    `${pad(time.getUTCHours(), 2)}${pad(time.getUTCMinutes(), 2)}${pad(time.getUTCSeconds(), 2)}`,
    pad(time.getUTCMilliseconds(), 3),
  ].join("-") as ToolBackupId;
}

/**
 * Reads a backup identifier.
 *
 * @throws If it is not the identifier of an instant, `YYYYMMDD-HHMMSS-mmm`.
 */
export function toolBackupId(text: string): ToolBackupId {
  const match = BACKUP_PATTERN.exec(text);
  if (match === null) {
    throw new Error("A tool backup identifier is the time it started, YYYYMMDD-HHMMSS-mmm.");
  }
  const [, year, month, day, hours, minutes, seconds, milliseconds] = match.map(Number);
  const time = new Date(
    Date.UTC(year ?? 0, (month ?? 0) - 1, day ?? 0, hours ?? 0, minutes ?? 0, seconds ?? 0, milliseconds ?? 0),
  );
  if (toolBackupIdAt(time) !== text) {
    throw new Error("A tool backup identifier is the time it started, YYYYMMDD-HHMMSS-mmm.");
  }
  return text as ToolBackupId;
}

/** The instant a backup identifier names. */
export function toolBackupTime(backup: ToolBackupId): Date {
  const [day = "", time = "", milliseconds = ""] = backup.split("-");
  return new Date(
    Date.UTC(
      Number(day.slice(0, 4)),
      Number(day.slice(4, 6)) - 1,
      Number(day.slice(6, 8)),
      Number(time.slice(0, 2)),
      Number(time.slice(2, 4)),
      Number(time.slice(4, 6)),
      Number(milliseconds),
    ),
  );
}

/** The folder of every tool backup. */
export const TOOL_BACKUPS_PREFIX = `${INTERFACE_FOLDER}/`;

/** The folder of an interface key: its certificate and its backups. */
export function interfacePrefix(id: InterfaceId): string {
  return `${TOOL_BACKUPS_PREFIX}${interfaceId(id)}/`;
}

/** Where an interface key's certificate is stored. */
export function interfaceCertificateKey(id: InterfaceId): string {
  return `${interfacePrefix(id)}certificate`;
}

/** Where the retirement of an interface key is stored: the time after which none of its backups is trusted. */
export function interfaceRetirementKey(id: InterfaceId): string {
  return `${interfacePrefix(id)}retired`;
}

/** The folder of a backup. */
export function toolBackupPrefix(id: InterfaceId, backup: ToolBackupId): string {
  return `${interfacePrefix(id)}${toolBackupId(backup)}/`;
}

/** The objects of a backup. */
export function toolBackupKeys(
  id: InterfaceId,
  backup: ToolBackupId,
): { readonly manifest: string; readonly key: string; readonly data: string } {
  const prefix = toolBackupPrefix(id, backup);
  return { manifest: `${prefix}manifest`, key: `${prefix}key`, data: `${prefix}data` };
}

/** What a key under `interface/` is: a certificate, an object of a backup, or neither. */
export type ToolBackupObject =
  | { readonly kind: "certificate"; readonly interface: InterfaceId }
  | { readonly kind: "retirement"; readonly interface: InterfaceId }
  | {
      readonly kind: "manifest" | "key" | "data";
      readonly interface: InterfaceId;
      readonly backup: ToolBackupId;
    };

/** Reads a key of the repository as an object of the tool backups, or gives undefined. */
export function parseToolBackupKey(key: string): ToolBackupObject | undefined {
  if (!key.startsWith(TOOL_BACKUPS_PREFIX)) return undefined;
  const parts = key.slice(TOOL_BACKUPS_PREFIX.length).split("/");
  try {
    if (parts.length === 2 && parts[1] === "certificate") {
      return { kind: "certificate", interface: interfaceId(parts[0] ?? "") };
    }
    if (parts.length === 2 && parts[1] === "retired") {
      return { kind: "retirement", interface: interfaceId(parts[0] ?? "") };
    }
    const kind = parts[2];
    if (parts.length === 3 && (kind === "manifest" || kind === "key" || kind === "data")) {
      return { kind, interface: interfaceId(parts[0] ?? ""), backup: toolBackupId(parts[1] ?? "") };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
