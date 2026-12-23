// The delays the monitoring waits, as settings (docs/adr/0031-make-the-monitoring-s-delays-settings.md): each has its
// production value, which applies when the setting is absent, and bounds that a setting cannot leave, so that no
// value turns an alert off or makes it fire at every restart. The trials take them short; the production values stay
// proven by the tests of the core, the agent and the server. The agent reads its own from its environment, which the
// tools of the trials write; the server reads the interface's from its own environment.

import type { TaskVariable } from "../seams/jobs.js";

/** A delay that a setting may change, in milliseconds. */
export interface DelaySetting {
  /** The environment variable that holds it, as a duration such as `90s`, `5m` or `1h`. */
  readonly variable: string;
  /** Its production value, when the variable is absent. */
  readonly standard: number;
  readonly min: number;
  readonly max: number;
}

/** A set of delays, by name. */
export type DelaySettings = Readonly<Record<string, DelaySetting>>;

/** The values of a set of delays, in milliseconds. */
export type Delays<S extends DelaySettings> = { readonly [K in keyof S]: number };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * The agent's delays. Its state, and its heartbeat with it, never comes less often than every minute: the interface's
 * silence, two minutes at the shortest, counts on it. Nor do the uploads of its current segment and the parts of its
 * indexes: the end of the restore window follows them, a minute behind at most (docs/adr/0008).
 */
export const AGENT_DELAYS = {
  /** How often the agent writes its state and sends its heartbeat. */
  stateEvery: { variable: "PITRUS_DELAY_STATE_EVERY", standard: MINUTE, min: 5 * SECOND, max: MINUTE },
  /** The shortest time between two uploads of the current segment. */
  currentSegmentEvery: { variable: "PITRUS_DELAY_CURRENT_SEGMENT", standard: MINUTE, min: 5 * SECOND, max: MINUTE },
  /** The shortest time between two parts of an index, but the part that closes it. */
  indexPartEvery: { variable: "PITRUS_DELAY_INDEX_PART", standard: MINUTE, min: 5 * SECOND, max: MINUTE },
  /** How long a failure lasts before it alerts. */
  failureAlertAfter: { variable: "PITRUS_DELAY_FAILURE_ALERT", standard: 5 * MINUTE, min: 30 * SECOND, max: HOUR },
  /** How long the agent waits for a database at start-up before it alerts. */
  startupGrace: { variable: "PITRUS_DELAY_STARTUP_GRACE", standard: 10 * MINUTE, min: 30 * SECOND, max: HOUR },
  /** Past this age of the oldest log not yet listed, the agent alerts (`upload-lag`). */
  uploadLagWarning: { variable: "PITRUS_DELAY_UPLOAD_LAG", standard: 15 * MINUTE, min: MINUTE, max: 24 * HOUR },
} as const satisfies DelaySettings;

/**
 * The interface's delays. Its rounds come at least every minute, and an agent is silent after two minutes at the
 * shortest: longer than the agent's state and a round, a minute each at the longest. Its warning of log late is the
 * agent's, the same variable, value and bounds: the screen and the alert agree when both take the same setting.
 */
export const INTERFACE_DELAYS = {
  /** How often the interface reads the repository. */
  roundEvery: { variable: "PITRUS_DELAY_MONITOR_ROUND", standard: MINUTE, min: 10 * SECOND, max: MINUTE },
  /** How long an agent's state may stay unchanged before the agent is silent (`agent-silent`). */
  silentAfter: { variable: "PITRUS_DELAY_AGENT_SILENT", standard: 15 * MINUTE, min: 2 * MINUTE, max: HOUR },
  /** Past this lag of a database's uploads, which its agent reports, the interface warns (`upload-lag`). */
  uploadLagWarning: AGENT_DELAYS.uploadLagWarning,
} as const satisfies DelaySettings;

const DURATION = /^(\d+)(ms|s|m|h|d)$/u;
const UNITS: readonly (readonly [string, number])[] = [
  ["d", 24 * HOUR],
  ["h", HOUR],
  ["m", MINUTE],
  ["s", SECOND],
  ["ms", 1],
];

/** Reads a duration such as `90s`, `5m` or `1h`, in milliseconds; undefined if it is not one. */
export function parseDelay(text: string): number | undefined {
  const match = DURATION.exec(text.trim());
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  const value = Number(match[1]) * (UNITS.find(([unit]) => unit === match[2])?.[1] ?? 0);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** A duration in milliseconds, in the largest unit that divides it, such as `5m` or `90s`. */
export function formatDelay(milliseconds: number): string {
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new Error("A delay is a positive whole number of milliseconds.");
  }
  const [unit, size] = UNITS.find(([, size]) => milliseconds % size === 0) ?? ["ms", 1];
  return `${String(milliseconds / size)}${unit}`;
}

/** The production value of each delay. */
export function standardDelays<S extends DelaySettings>(settings: S): Delays<S> {
  return Object.fromEntries(Object.entries(settings).map(([name, setting]) => [name, setting.standard])) as Delays<S>;
}

/**
 * Reads a set of delays from an environment: an absent or empty variable gives the production value. A value that is
 * not a duration, or out of its bounds, is a problem, which names the variable and its bounds, never the value.
 */
export function readDelays<S extends DelaySettings>(
  settings: S,
  environment: Readonly<Record<string, string | undefined>>,
): { readonly delays: Delays<S>; readonly problems: readonly string[] } {
  const problems: string[] = [];
  const delays = Object.fromEntries(
    Object.entries(settings).map(([name, setting]) => {
      const text = environment[setting.variable]?.trim() ?? "";
      if (text === "") return [name, setting.standard];
      const value = parseDelay(text);
      if (value === undefined || value < setting.min || value > setting.max) {
        problems.push(
          `${setting.variable} is a duration from ${formatDelay(setting.min)} to ${formatDelay(setting.max)}, ` +
            `such as ${formatDelay(setting.standard)}.`,
        );
        return [name, setting.standard];
      }
      return [name, value];
    }),
  ) as Delays<S>;
  return { delays, problems };
}

/**
 * Writes the delays given as environment variables, in the order of the set, each only where it differs from its
 * production value: an agent at the production values gets none, as before the delays were settings.
 *
 * @throws If a delay is not a whole number of milliseconds within its bounds.
 */
export function delayVariables<S extends DelaySettings>(settings: S, delays: Partial<Delays<S>>): TaskVariable[] {
  return Object.entries(settings).flatMap(([name, setting]) => {
    const value = (delays as Partial<Record<string, number>>)[name];
    if (value === undefined || value === setting.standard) return [];
    if (!Number.isSafeInteger(value) || value < setting.min || value > setting.max) {
      throw new Error(
        `The delay ${name} is from ${formatDelay(setting.min)} to ${formatDelay(setting.max)}, in whole milliseconds.`,
      );
    }
    return [{ name: setting.variable, value: formatDelay(value) }];
  });
}
