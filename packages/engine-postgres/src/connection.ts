// How the agent's tools reach a database, and what the engine first asks it over a replication connection.

import type { DatabaseAccess } from "@pitrus/core";

import { type PostgresLineage } from "./positions.js";
import { runToText, type ToolRunner } from "./tools.js";
import { majorOf, releaseOf } from "./versions.js";

/** The environment through which libpq's tools reach a database: the password in PGPASSWORD, never an argument. */
export function libpqEnvironment(access: DatabaseAccess): Record<string, string> {
  return {
    PGHOST: access.host,
    PGPORT: String(access.port),
    PGUSER: access.account,
    PGPASSWORD: access.password.reveal(),
    PGCONNECT_TIMEOUT: "10",
    PGAPPNAME: "pitrus",
  };
}

/** What a database says of itself over a replication connection. */
export interface SystemIdentity extends PostgresLineage {
  /** Where its log is written up to, as an LSN. */
  readonly position: string;
  /** The size of its WAL segments, in bytes. */
  readonly segmentSize: number;
  /** Its major version. */
  readonly major: number;
  /** Its release, as "17.4". */
  readonly release: string;
}

const SIZE = /^(\d+)(B|kB|MB|GB|TB)$/u;
const UNITS: Readonly<Record<string, number>> = { B: 1, kB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

/** Reads a size as PostgreSQL shows it, such as "16MB". */
export function parseSize(text: string): number {
  const match = SIZE.exec(text.trim());
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error(`Not a size of PostgreSQL: ${text}.`);
  }
  return Number(match[1]) * (UNITS[match[2]] ?? 1);
}

/** How long a database may take to say who it is before psql is stopped: it answers at once when it answers. */
export const IDENTIFY_TIMEOUT_MS = 30_000;

/**
 * Asks a database for its system identifier, timeline, log position, segment size and version, over a physical
 * replication connection: the replication account needs no other right. A database that accepts the connection and
 * never answers stops psql, after `timeoutMs` or once `signal` aborts: the asking fails.
 */
export async function identify(
  tools: ToolRunner,
  access: DatabaseAccess,
  { timeoutMs = IDENTIFY_TIMEOUT_MS, signal }: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<SystemIdentity> {
  const output = await runToText(
    tools,
    "psql",
    [
      "-X",
      "-q",
      "-At",
      "-d",
      "replication=true",
      "-c",
      "IDENTIFY_SYSTEM",
      "-c",
      "SHOW wal_segment_size",
      "-c",
      "SHOW server_version_num",
      "-c",
      "SHOW server_version",
    ],
    libpqEnvironment(access),
    { timeoutMs, signal },
  );
  const [system, size, version, named] = output.trim().split("\n");
  const [systemIdentifier, timeline, position] = (system ?? "").split("|");
  if (
    systemIdentifier === undefined ||
    timeline === undefined ||
    position === undefined ||
    size === undefined ||
    version === undefined
  ) {
    throw new Error("The database did not identify itself.");
  }
  const major = majorOf(version);
  if (major === undefined) {
    throw new Error(`The database reports an unknown version, ${version}.`);
  }
  return {
    systemIdentifier,
    timeline: Number(timeline),
    position,
    segmentSize: parseSize(size),
    major,
    release: releaseOf(version, named),
  };
}
