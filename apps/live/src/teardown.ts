// The putting away after a run: every step is tried, even after another failed, so that a service that does not go
// away does not keep the member's services from being given back, the databases from being deleted or the bucket
// from being emptied; then it fails, naming each step that failed.

/** One step of the putting away. */
export interface TeardownStep {
  /** What it puts away, for the error. */
  readonly what: string;
  readonly run: () => Promise<void>;
}

/** Runs every step in order, whatever happens to the others; fails at the end naming those that failed. */
export async function runEveryStep(steps: readonly TeardownStep[]): Promise<void> {
  const failed: string[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch (error) {
      failed.push(`${step.what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed.length > 0) {
    throw new Error(`The putting away failed at ${String(failed.length)} step(s):\n${failed.join("\n")}`);
  }
}
