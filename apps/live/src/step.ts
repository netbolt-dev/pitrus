// The run a tool belongs to (`PITRUS_LIVE_PREFIX`, `s10-` by default): every name the tools give derives from its
// prefix, so that the global setup finds and deletes all of them, and its folder of the bucket.
//
// A step's prefix is `sNN-`. Several runs of one step go at once in lanes, each with its own prefix: the step's
// number and one letter, `s27a-`, `s27b-`. A lane owns its names and its folder of the bucket, `pitrus-v1/s27/a/`; the
// step's own prefix owns its lanes' too, which a run of the step without a lane puts away, and therefore never runs
// beside one of its lanes (src/run-lock.ts).

/** Whether a text is a run's prefix: `s`, two digits, perhaps a lane's letter, a hyphen. */
export function isStepPrefix(prefix: string): boolean {
  return /^s\d{2}[a-z]?-$/u.test(prefix);
}

/** The prefix of the services of a run, from the environment. */
export function stepPrefix(environment: Readonly<Record<string, string | undefined>> = process.env): string {
  const prefix = environment.PITRUS_LIVE_PREFIX ?? "s10-";
  if (!isStepPrefix(prefix)) throw new Error("PITRUS_LIVE_PREFIX is a step's prefix, s10-, or a lane's, s10a-.");
  return prefix;
}

/** The run's word, `s10` or `s10a`: the start of the owners the core derives names from, and of its locks. */
export const stepWord = (prefix: string): string => prefix.slice(0, -1);

/** The step a run's word belongs to: `s10` for `s10` and `s10a`. */
export const stepOf = (word: string): string => word.slice(0, 3);

/** The lane of a run's word, `a` for `s10a`, or none for the step's own. */
export const laneOf = (word: string): string | undefined => (word.length > 3 ? word.slice(3) : undefined);

/** Whether two runs' words cannot run at once: the same, or a step and one of its lanes. */
export function overlapping(a: string, b: string): boolean {
  return a === b || (stepOf(a) === stepOf(b) && (laneOf(a) === undefined || laneOf(b) === undefined));
}

/**
 * Whether a service belongs to a run: named with its prefix, or a name the core derives,
 * `pitrus-<purpose>-<owner>[-<detail>]`, whose owner (an agent, a procedure, a database) starts with the run's word.
 * The step's own prefix takes its lanes' names too.
 */
export function ofTheStep(name: string, prefix: string): boolean {
  const word = stepWord(prefix);
  const own = laneOf(word) === undefined ? `${word}[a-z]?` : word;
  return (
    new RegExp(`^${own}-`, "u").test(name) || new RegExp(`^pitrus-[a-z0-9]+(?:-[a-z0-9]+)*?-${word}`, "u").test(name)
  );
}
