// What the suite of the user journeys (live/journeys.live.ts) decides without the test Dokploy: its phases, which
// phase needs which before it, the access modes and versions a run tries, and the objects of the repository it looks
// for.
import type { ObjectStorage } from "@pitrus/core";

import type { Mode } from "./interface.js";

/** The phases of the journeys, in the order a run plays them. */
export const JOURNEY_PHASES = [
  "install",
  "settle",
  "protect",
  "restore",
  "copy-back",
  "repoint",
  "come-back",
  "alert",
  "large-database",
  "deactivate",
] as const;

export type JourneyPhase = (typeof JOURNEY_PHASES)[number];

/** The phases a run plays when PITRUS_LIVE_ONLY names none: all but the large database's, which runs alone. */
export const PLAYED_BY_DEFAULT: readonly JourneyPhase[] = JOURNEY_PHASES.filter((phase) => phase !== "large-database");

/** The phases the later ones need: a run stops once one of them failed. */
export const ENSURED: readonly JourneyPhase[] = ["install", "settle", "protect"];

/** What each phase needs played before it, in the same run. */
const NEEDS: Readonly<Record<JourneyPhase, readonly JourneyPhase[]>> = {
  install: [],
  settle: ["install"],
  protect: ["settle"],
  restore: ["protect"],
  "copy-back": ["protect"],
  repoint: ["protect"],
  "come-back": ["protect"],
  alert: ["protect"],
  "large-database": ["settle"],
  deactivate: ["protect"],
};

/** The phases a run plays, with those they need before them, played as their set-up. */
export function needsOf(selected: ReadonlySet<JourneyPhase>): Set<JourneyPhase> {
  const needed = new Set<JourneyPhase>();
  const add = (phase: JourneyPhase): void => {
    if (needed.has(phase)) return;
    needed.add(phase);
    for (const before of NEEDS[phase]) add(before);
  };
  for (const phase of selected) add(phase);
  return needed;
}

type Environment = Readonly<Record<string, string | undefined>>;

/** The items of a list separated by commas, without blanks; none when the variable is unset or empty. */
function listOf(value: string | undefined): string[] | undefined {
  const items = value
    ?.split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items === undefined || items.length === 0 ? undefined : items;
}

const MODES: readonly Mode[] = ["sealed", "disposable", "manual"];

/** The access modes a run tries: PITRUS_LIVE_MODES, or the sealed key, the product's default. */
export function chosenModes(environment: Environment = process.env): Mode[] {
  const asked = listOf(environment.PITRUS_LIVE_MODES);
  if (asked === undefined) return ["sealed"];
  const unknown = asked.filter((item) => !(MODES as readonly string[]).includes(item));
  if (unknown.length > 0) {
    throw new Error(
      `PITRUS_LIVE_MODES names modes that do not exist: ${unknown.join(", ")}. Its modes: ${MODES.join(", ")}.`,
    );
  }
  return MODES.filter((mode) => asked.includes(mode));
}

/** The major versions of PostgreSQL the product supports, each protected and restored by the journeys. */
export const VERSIONS: readonly number[] = [15, 16, 17, 18, 19];

/** The versions a run tries: PITRUS_LIVE_VERSIONS, or all five. */
export function chosenVersions(environment: Environment = process.env): number[] {
  const asked = listOf(environment.PITRUS_LIVE_VERSIONS);
  if (asked === undefined) return [...VERSIONS];
  const unknown = asked.filter((item) => !VERSIONS.map(String).includes(item));
  if (unknown.length > 0) {
    throw new Error(
      `PITRUS_LIVE_VERSIONS names versions the journeys do not try: ${unknown.join(", ")}. ` +
        `Its versions: ${VERSIONS.join(", ")}.`,
    );
  }
  return VERSIONS.filter((version) => asked.includes(String(version)));
}

/**
 * Whether a key of the repository is a complete segment of a database's log, which an index lists: an upload of the
 * current segment (`.current-N`) is listed by none, and its deletion damages nothing.
 */
export function isCompleteSegment(key: string, databaseId: string): boolean {
  return key.includes(`/${databaseId}/`) && key.includes("/log/") && !/\.current-\d+$/u.test(key);
}

/** The first complete segment of a database's log in the repository, if there is one yet. */
export async function completeSegment(repository: ObjectStorage, databaseId: string): Promise<string | undefined> {
  for await (const key of repository.list("")) {
    if (isCompleteSegment(key, databaseId)) return key;
  }
  return undefined;
}

/** The start-up arguments of a database as Dokploy gives it, none when it has none. */
export function largeDatabaseArguments(database: Readonly<Record<string, unknown>>): string[] {
  return Array.isArray(database.args) ? database.args.map(String) : [];
}
