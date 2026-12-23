// The phases of a trial (S27): each one plays alone, so that a phase that failed late is replayed
// without the others. `PITRUS_LIVE_ONLY` names the phases a run plays, separated by commas; a trial then sets up only
// what those need. A phase that fails does not stop the next ones; the run fails at the end, naming each phase that
// failed, how long each took, and the command that replays the failed ones alone.

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The phases a run plays: those PITRUS_LIVE_ONLY names, or those played by default (all, unless the trial keeps some
 * for when they are named, such as a phase that runs alone); refuses a name the trial does not have.
 */
export function selectedPhases<P extends string>(
  all: readonly P[],
  environment: Environment = process.env,
  byDefault: readonly P[] = all,
): Set<P> {
  const asked = environment.PITRUS_LIVE_ONLY?.split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (asked === undefined || asked.length === 0) return new Set(all.filter((phase) => byDefault.includes(phase)));
  const unknown = asked.filter((item) => !(all as readonly string[]).includes(item));
  if (unknown.length > 0) {
    throw new Error(
      `PITRUS_LIVE_ONLY names phases this trial does not have: ${unknown.join(", ")}. ` +
        `Its phases: ${all.join(", ")}.`,
    );
  }
  return new Set(all.filter((phase) => asked.includes(phase)));
}

const minutes = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  return `${String(Math.floor(seconds / 60))} min ${String(seconds % 60).padStart(2, "0")} s`;
};

/** The phases of one run of a trial. */
export class Phases<P extends string> {
  readonly selected: ReadonlySet<P>;
  readonly #tool: string;
  readonly #errors: () => number;
  readonly #log: (line: string) => void;
  readonly #report: string[] = [];
  readonly #failed: P[] = [];
  /** The run's prefix, which the command that replays a phase gives when it is not the default. */
  readonly #prefix: string | undefined;

  /**
   * `tool` is the script that runs the trial (`restore`); `errors` counts the failures recorded so far without a
   * throw (`expect.soft`), so that they count against the phase they happened in; `byDefault`, the phases a run plays
   * when PITRUS_LIVE_ONLY names none, all unless given.
   */
  constructor(
    tool: string,
    all: readonly P[],
    options: {
      readonly environment?: Environment;
      readonly errors?: () => number;
      readonly log?: (line: string) => void;
      readonly byDefault?: readonly P[];
    } = {},
  ) {
    this.#tool = tool;
    const environment = options.environment ?? process.env;
    this.selected = selectedPhases(all, environment, options.byDefault);
    this.#prefix = environment.PITRUS_LIVE_PREFIX;
    this.#errors = options.errors ?? (() => 0);
    this.#log =
      options.log ??
      ((line) => {
        console.log(line);
      });
  }

  /** Whether a phase played so far failed. */
  get failed(): boolean {
    return this.#failed.length > 0;
  }

  /** Whether the run plays a phase. */
  has(phase: P): boolean {
    return this.selected.has(phase);
  }

  /**
   * Plays a phase if the run has it; records whether it failed, and how long it took, without stopping the run. A phase
   * played in parts, such as its minute and then its restores, names each `part`. Phases played at once share the
   * failures recorded without a throw meanwhile: each of them counts as failed, and a replay plays them all.
   */
  async run(phase: P, body: () => Promise<void>, part?: string): Promise<void> {
    if (!this.has(phase)) return;
    const errors = this.#errors();
    const started = Date.now();
    const name = part === undefined ? phase : `${phase} (${part})`;
    this.#log(`Phase ${name}: started`);
    let thrown: unknown;
    try {
      await body();
    } catch (error) {
      thrown = error;
    }
    const failed = thrown !== undefined || this.#errors() > errors;
    if (failed && !this.#failed.includes(phase)) this.#failed.push(phase);
    const line = `Phase ${name}: ${failed ? "FAILED" : "passed"} in ${minutes(Date.now() - started)}`;
    this.#report.push(line);
    this.#log(thrown === undefined ? line : `${line}: ${thrown instanceof Error ? thrown.message : "an error"}`);
  }

  /** What each phase gave, then the command that replays the failed ones, if any. */
  summary(): string[] {
    return this.#failed.length === 0
      ? [...this.#report]
      : [
          ...this.#report,
          "Replay the failed phases alone: " +
            (this.#prefix === undefined ? "" : `PITRUS_LIVE_PREFIX=${this.#prefix} `) +
            `PITRUS_LIVE_ONLY=${this.#failed.join(",")} pnpm --filter @pitrus/live ${this.#tool}`,
        ];
  }

  /** Fails if a phase threw, naming each; failures recorded without a throw fail the test by themselves. */
  finish(): void {
    if (this.#failed.length > 0) throw new Error(this.summary().join("\n"));
  }
}

/** Runs bodies at most so many at once (`atMost`). */
export interface Limited {
  <T>(body: () => Promise<T>): Promise<T>;
  /** One place more, as when a place kept for another step is free. */
  widen(): void;
}

/**
 * Runs the bodies given to it at most `count` at once, the others waiting in the order they came: for steps that each
 * hold services on the test server, such as restored copies, which its memory bounds.
 */
export function atMost(count: number): Limited {
  let places = count;
  let running = 0;
  const waiting: (() => void)[] = [];
  const limited = async <T>(body: () => Promise<T>): Promise<T> => {
    while (running >= places) await new Promise<void>((resolve) => waiting.push(resolve));
    running++;
    try {
      return await body();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
  return Object.assign(limited, {
    widen(): void {
      places++;
      waiting.shift()?.();
    },
  });
}
