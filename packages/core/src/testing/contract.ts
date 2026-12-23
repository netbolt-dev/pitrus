// Contract tests that any adapter of a seam replays: the fakes of the core here, the real adapters in their own
// packages, each with its test runner (`for (const check of engineContract) it(check.name, () => check.run(...))`).
// They use no test library, so that the core ships them without depending on one.

/** One property every adapter of a seam must have, checked against a subject the adapter's tests prepare. */
export interface ContractCheck<Subject> {
  readonly name: string;
  /**
   * Why the check does not apply to a subject, which lacks what it needs, or undefined when it does. A check that does
   * not apply passes without checking anything: a runner marks it skipped, with this reason
   * (`it.skipIf(check.skipped?.(subject) !== undefined)`).
   */
  skipped?(subject: Subject): string | undefined;
  run(subject: Subject): Promise<void>;
}

/** Thrown when an adapter breaks its seam's contract. */
export class ContractViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractViolation";
  }
}

/** Fails the check with a message unless the condition holds. */
export function ensure(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new ContractViolation(message);
  }
}
