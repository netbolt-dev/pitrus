/** The time, as a port: tests move it forward to expire sessions and ceremonies. */
export interface Clock {
  now(): Date;
}

export const CLOCK = Symbol("Clock");

export const systemClock: Clock = { now: () => new Date() };

/** The time `milliseconds` after `from`, as an ISO 8601 string in UTC. */
export function later(from: Date, milliseconds: number): string {
  return new Date(from.getTime() + milliseconds).toISOString();
}
