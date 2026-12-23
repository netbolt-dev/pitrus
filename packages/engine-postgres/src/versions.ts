// The versions of PostgreSQL the engine supports, and what each can do (docs/adr/0013-postgresql-engine.md).

import type { EngineCapabilities } from "@pitrus/core";

/** The major versions of PostgreSQL that Pitrus supports. */
export const SUPPORTED_MAJORS: readonly number[] = Object.freeze([15, 16, 17, 18, 19]);

/** The first major version with incremental backups (`pg_basebackup --incremental`, `summarize_wal`). */
export const FIRST_INCREMENTAL_MAJOR = 17;

// "17", "17.4", "17beta1", "19devel", or `server_version_num` ("170004"), as images and servers report them.
const VERSION = /^(\d+)(?:\.\d+|beta\d+|rc\d+|devel)?$/u;

/** A pre-release: a beta, a release candidate or a development version, as `server_version` names it. */
const PRE_RELEASE = /^\d+(?:beta\d+|rc\d+|devel)$/u;

/** Whether a version text names a pre-release of PostgreSQL. */
export function isPreRelease(version: string): boolean {
  return PRE_RELEASE.test(version.trim());
}

/**
 * The family of a supported version: its major version, whose releases write the same backups and the same log; a
 * pre-release alone, since its catalog may change from one pre-release to the next and up to the release.
 *
 * @throws If the version is not one Pitrus supports.
 */
export function familyOf(version: string): string {
  const major = supportedMajor(version);
  return isPreRelease(version) ? version.trim() : String(major);
}

/**
 * The latest of releases of one family, which wrote the chains a restore reads: its family, and its minor version, 0
 * for a release that names none ("17") or a pre-release, which is its family alone. The version it was read from is
 * kept, to be named in a refusal.
 *
 * @throws If there is none, if one is not supported, or if two belong to different families: a chain never spans
 *   two, and a restore never reads chains of two.
 */
export function latestRelease(versions: readonly string[]): {
  readonly family: string;
  readonly minor: number;
  readonly version: string;
} {
  let latest: { family: string; minor: number; version: string } | undefined;
  for (const version of versions) {
    const family = familyOf(version);
    if (latest !== undefined && latest.family !== family) {
      throw new Error(`PostgreSQL ${latest.version} and ${version.trim()} belong to two families.`);
    }
    const minor = isPreRelease(version) ? 0 : Number(/^\d+\.(\d+)$/u.exec(version.trim())?.[1] ?? "0");
    if (latest === undefined || minor > latest.minor) latest = { family, minor, version: version.trim() };
  }
  if (latest === undefined) throw new Error("No version wrote the chains.");
  return latest;
}

/**
 * The major version a version text names, or `undefined` if it names none: a major version ("17"), a release
 * ("17.4"), or `server_version_num` ("170004").
 */
export function majorOf(version: string): number | undefined {
  const match = VERSION.exec(version.trim());
  if (match?.[1] === undefined) {
    return undefined;
  }
  const number = Number(match[1]);
  return number >= 100_000 ? Math.floor(number / 10_000) : number;
}

/** Whether Pitrus supports a version of PostgreSQL. */
export function supportsVersion(version: string): boolean {
  const major = majorOf(version);
  return major !== undefined && SUPPORTED_MAJORS.includes(major);
}

/**
 * The supported major version a version text names.
 *
 * @throws If the version is not one Pitrus supports.
 */
export function supportedMajor(version: string): number {
  const major = majorOf(version);
  if (major === undefined || !SUPPORTED_MAJORS.includes(major)) {
    throw new Error(`Pitrus does not support PostgreSQL ${version}: it supports versions 15 to 19.`);
  }
  return major;
}

/**
 * The release a server runs, as "17.4", from `server_version_num`, or as "18beta1" from `server_version` for a
 * pre-release, whose `server_version_num` is that of the release (180000 for 18beta1 as for 18.0).
 */
export function releaseOf(serverVersionNumber: string, serverVersion?: string): string {
  const named = serverVersion?.trim().split(/\s+/u)[0] ?? "";
  if (isPreRelease(named) && majorOf(named) === majorOf(serverVersionNumber)) {
    return named;
  }
  const number = Number(serverVersionNumber);
  if (!Number.isInteger(number) || number < 100_000) {
    throw new Error("Not a server_version_num of PostgreSQL 10 or later.");
  }
  return `${String(Math.floor(number / 10_000))}.${String(number % 100)}`;
}

/** What PostgreSQL can do at a major version. */
export function capabilitiesOf(major: number): EngineCapabilities {
  return Object.freeze({
    backupForm: "physical",
    incrementalBackups: major >= FIRST_INCREMENTAL_MAJOR,
    restoreMode: "prepare-storage",
    logRetention: "held",
    activationRestarts: true,
    activationChangesNature: false,
    atomicCopyBack: true,
  });
}
