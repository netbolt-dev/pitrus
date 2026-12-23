// How the V8 check tells that the test server really restarted (live/reboot.live.ts): Dokploy's API stops answering
// for a while, not once, then answers again; and the receiver, which Docker starts again with the server
// (`restart: unless-stopped`), says it listens once more than before.

/** What the receiver prints each time it starts. */
export const RECEIVER_START_LINE = "pitrus-receiver listening";

/** How many times the receiver started, by its log lines. */
export const receiverStarts = (lines: readonly string[]): number =>
  lines.filter((line) => line.startsWith(RECEIVER_START_LINE)).length;

export interface StreakOptions {
  /** How many answers in a row it takes. */
  readonly streak: number;
  readonly everyMs: number;
  readonly timeoutMs: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

/**
 * Calls `probe` every `everyMs` until it gives `wanted` `streak` times in a row, for at most `timeoutMs`: a single
 * failed call (the network of the person's computer, a slow answer, Dokploy alone restarting) is no restart.
 */
export async function waitForStreak(
  what: string,
  probe: () => Promise<boolean>,
  wanted: boolean,
  options: StreakOptions,
): Promise<void> {
  const deadline = options.now() + options.timeoutMs;
  let inARow = 0;
  for (;;) {
    inARow = (await probe()) === wanted ? inARow + 1 : 0;
    if (inARow >= options.streak) return;
    if (options.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await options.sleep(options.everyMs);
  }
}
