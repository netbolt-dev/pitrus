import { Inject, Injectable } from "@nestjs/common";

import { CLOCK, type Clock } from "../clock.js";
import { ApiError } from "../security/api-error.js";
import { hashToken } from "../tokens.js";

/** The failures in a row that a name may have before its next attempt waits. */
export const FREE_FAILURES = 5;
export const FIRST_WAIT = 30 * 1000;
export const LONGEST_WAIT = 15 * 60 * 1000;
/** A name whose last failure is older than this starts again from nothing. */
const FORGOTTEN_AFTER = 24 * 60 * 60 * 1000;
/** The names followed at once: past it, the one whose last failure is the oldest goes. */
const NAMES = 10_000;

interface Failures {
  count: number;
  last: number;
}

/**
 * The attempts with a password, counted by name (docs/adr/0057), beside the limit of each address: after five failures
 * in a row, each attempt waits longer, fifteen minutes at most. The password, its code and the confirmations count
 * together, and only a complete sign-in clears the count. A name that has no account counts like the others, so that
 * the wait tells nothing. Kept in memory: a restart clears it.
 */
@Injectable()
export class PasswordAttempts {
  readonly #failures = new Map<string, Failures>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** @throws {ApiError} `sign_in_held`, with the seconds left, while the name waits. */
  check(comparedName: string): void {
    const failures = this.#failures.get(hashToken(comparedName));
    if (failures === undefined || failures.count < FREE_FAILURES) return;
    const wait = Math.min(FIRST_WAIT * 2 ** (failures.count - FREE_FAILURES), LONGEST_WAIT);
    const left = failures.last + wait - this.clock.now().getTime();
    if (left > 0) {
      throw new ApiError("sign_in_held", { retryAfter: Math.ceil(left / 1000) });
    }
  }

  fail(comparedName: string): void {
    const now = this.clock.now().getTime();
    const key = hashToken(comparedName);
    const known = this.#failures.get(key);
    const count = known === undefined || now - known.last > FORGOTTEN_AFTER ? 1 : known.count + 1;
    // Written again at the end of the map, which its order thus keeps from the oldest failure to the latest.
    this.#failures.delete(key);
    this.#failures.set(key, { count, last: now });
    for (const [oldest, { last }] of this.#failures) {
      if (this.#failures.size <= NAMES && now - last <= FORGOTTEN_AFTER) break;
      this.#failures.delete(oldest);
    }
  }

  /** After a complete sign-in. */
  clear(comparedName: string): void {
    this.#failures.delete(hashToken(comparedName));
  }
}
