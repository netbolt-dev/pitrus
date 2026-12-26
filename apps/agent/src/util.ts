// Small tools of the agent: waiting that a stop interrupts, a bound on concurrent work, reading a stream whole.

import { LineageEndedError, LogLostError } from "@pitrus/core";

/** Waits, or less if the signal aborts. Never rejects. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** A delay that doubles with each failure, between two bounds. */
export function backoff(failures: number, min: number, max: number): number {
  return Math.min(max, min * 2 ** Math.min(Math.max(failures - 1, 0), 20));
}

/**
 * Whether an interval has passed since a time, both on the wall clock. A time still to come, as after the clock stepped
 * back, counts as passed: what comes at an interval goes now, rather than waiting for the clock to catch up.
 */
export function intervalPassed(interval: number, since: number, now: number): boolean {
  return now < since || now - since >= interval;
}

/** Runs at most a number of tasks at once. */
export class Limit {
  #running = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(private readonly most: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#running >= this.most) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#running++;
    try {
      return await task();
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }
}

/** A signal that wakes a sleeper early, and can be raised again. */
export class Wake {
  #controller = new AbortController();

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** Wakes whoever sleeps on the current signal. */
  raise(): void {
    const controller = this.#controller;
    this.#controller = new AbortController();
    controller.abort();
  }
}

/** Reads a stream to its end. */
export async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** A stream of bytes held in memory. */
export function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Whether a capture failed because its database left its lineage: the core's `LineageEndedError`, never a name. */
export function lineageEnded(error: unknown): boolean {
  return error instanceof LineageEndedError;
}

/** Whether a capture failed because the database dropped log it held for the agent. */
export function logLost(error: unknown): boolean {
  return error instanceof LogLostError;
}
