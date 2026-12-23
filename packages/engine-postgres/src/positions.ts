// Log positions and lineages of PostgreSQL, as the engine writes them for the core (docs/adr/0013-postgresql-engine.md).
//
// A lineage is the database's system identifier and its timeline: `<system identifier>/<timeline>`, both decimal.
// The timeline alone is not enough: a database whose volume was recreated starts again at timeline 1 with lower
// positions, under a new system identifier. A position is the lineage and an LSN: `<lineage>/<LSN>`, the LSN written
// as PostgreSQL 19 writes it, `%X/%08X`.

import { type Lineage, lineage as asLineage, type LogPosition, logPosition } from "@pitrus/core";

const SYSTEM_IDENTIFIER = /^\d{1,20}$/u;
const TIMELINE = /^[1-9]\d{0,9}$/u;
const LSN = /^([0-9A-Fa-f]{1,8})\/([0-9A-Fa-f]{1,8})$/u;
const MAX_TIMELINE = 0xffff_ffff;

/** A lineage of PostgreSQL, read. */
export interface PostgresLineage {
  readonly systemIdentifier: string;
  readonly timeline: number;
}

/** A log position of PostgreSQL, read. */
export interface PostgresPosition extends PostgresLineage {
  readonly lsn: bigint;
}

/** Reads an LSN written `X/X`, as PostgreSQL writes it. */
export function parseLsn(text: string): bigint {
  const match = LSN.exec(text.trim());
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error("Not an LSN of PostgreSQL.");
  }
  return (BigInt(`0x${match[1]}`) << 32n) | BigInt(`0x${match[2]}`);
}

/** Writes an LSN as PostgreSQL 19 does: `%X/%08X`. */
export function formatLsn(lsn: bigint): string {
  if (lsn < 0n || lsn > 0xffff_ffff_ffff_ffffn) {
    throw new Error("An LSN is an unsigned 64-bit number.");
  }
  const high = (lsn >> 32n).toString(16).toUpperCase();
  const low = (lsn & 0xffff_ffffn).toString(16).toUpperCase().padStart(8, "0");
  return `${high}/${low}`;
}

function checkLineage(systemIdentifier: string, timeline: number): void {
  if (!SYSTEM_IDENTIFIER.test(systemIdentifier)) {
    throw new Error("A system identifier of PostgreSQL is a decimal number.");
  }
  if (!Number.isInteger(timeline) || timeline < 1 || timeline > MAX_TIMELINE) {
    throw new Error("A timeline of PostgreSQL is a number from 1 to 2^32 - 1.");
  }
}

/** Writes the lineage of a database: its system identifier and its timeline. */
export function postgresLineage(systemIdentifier: string, timeline: number): Lineage {
  checkLineage(systemIdentifier, timeline);
  return asLineage(`${systemIdentifier}/${String(timeline)}`);
}

/** Writes a position: a lineage and an LSN. */
export function postgresPosition(lineage: Lineage, lsn: bigint): LogPosition {
  const read = parseLineage(lineage);
  return logPosition(`${read.systemIdentifier}/${String(read.timeline)}/${formatLsn(lsn)}`);
}

/**
 * Reads a lineage this engine wrote.
 *
 * @throws If it is not one.
 */
export function parseLineage(text: string): PostgresLineage {
  const [systemIdentifier, timeline, ...rest] = text.split("/");
  if (systemIdentifier === undefined || timeline === undefined || rest.length > 0 || !TIMELINE.test(timeline)) {
    throw new Error("Not a lineage of the PostgreSQL engine.");
  }
  const read = { systemIdentifier, timeline: Number(timeline) };
  checkLineage(read.systemIdentifier, read.timeline);
  return read;
}

/**
 * Reads a position this engine wrote.
 *
 * @throws If it is not one.
 */
export function parsePosition(text: string): PostgresPosition {
  const parts = text.split("/");
  if (parts.length !== 4) {
    throw new Error("Not a position of the PostgreSQL engine.");
  }
  const [systemIdentifier, timeline, high, low] = parts as [string, string, string, string];
  const read = parseLineage(`${systemIdentifier}/${timeline}`);
  return { ...read, lsn: parseLsn(`${high}/${low}`) };
}

/** The lineage of a position. */
export function lineageOf(position: PostgresPosition): Lineage {
  return postgresLineage(position.systemIdentifier, position.timeline);
}

function sameLineage(a: PostgresLineage, b: PostgresLineage): boolean {
  return a.systemIdentifier === b.systemIdentifier && a.timeline === b.timeline;
}

/**
 * Orders two positions of one lineage.
 *
 * @throws If a position is not one of this engine, or the two are of different lineages.
 */
export function comparePositions(a: LogPosition, b: LogPosition): number {
  const left = parsePosition(a);
  const right = parsePosition(b);
  if (!sameLineage(left, right)) {
    throw new Error("Positions of two lineages do not compare.");
  }
  return left.lsn === right.lsn ? 0 : left.lsn < right.lsn ? -1 : 1;
}

/** Whether a segment that starts at `start` follows, with no gap, one that ends at `end`. */
export function positionsContinue(end: LogPosition, start: LogPosition): boolean {
  const left = parsePosition(end);
  const right = parsePosition(start);
  return sameLineage(left, right) && left.lsn === right.lsn;
}

/** The name of the WAL file that holds a position: timeline, then segment number, in 24 hexadecimal digits. */
export function walFileName(timeline: number, lsn: bigint, segmentSize: number): string {
  const size = BigInt(segmentSize);
  const perId = 0x1_0000_0000n / size;
  const segment = lsn / size;
  const hex = (value: bigint | number): string => value.toString(16).toUpperCase().padStart(8, "0");
  return `${hex(timeline)}${hex(segment / perId)}${hex(segment % perId)}`;
}

const WAL_FILE = /^([0-9A-F]{8})([0-9A-F]{8})([0-9A-F]{8})$/u;

/** Reads a WAL file name: its timeline and the LSN its segment starts at. */
export function parseWalFileName(name: string, segmentSize: number): { timeline: number; start: bigint } {
  const match = WAL_FILE.exec(name);
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
    throw new Error("Not the name of a WAL file.");
  }
  const size = BigInt(segmentSize);
  const perId = 0x1_0000_0000n / size;
  const segment = BigInt(`0x${match[2]}`) * perId + BigInt(`0x${match[3]}`);
  return { timeline: Number.parseInt(match[1], 16), start: segment * size };
}
