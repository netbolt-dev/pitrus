// Strict reading of the JSON documents of the repository (docs/adr/0008-repository-format.md): every field is
// checked, and a field that the format does not define is refused, so that two versions of Pitrus never read the same
// document two ways. Error messages name the field, never its value.

import { type ChangeTimes, changeTimes } from "../seams/engine.js";
import { timeRange, type TimeRange } from "../seams/values.js";
import { RepositoryError } from "./errors.js";

/** The version of the repository format that this version of Pitrus writes and reads. */
export const FORMAT_VERSION = 1;

/** A JSON object being read, with the key of the object it comes from, for the messages. */
export class Fields {
  readonly #value: Readonly<Record<string, unknown>>;
  readonly #seen = new Set<string>();

  private constructor(
    value: Readonly<Record<string, unknown>>,
    readonly objectKey: string,
    readonly path: string,
  ) {
    this.#value = value;
  }

  /**
   * Starts reading a JSON value that must be an object.
   *
   * @throws {RepositoryError} `invalid-document` if it is not one.
   */
  static of(value: unknown, objectKey: string, path = "document"): Fields {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new RepositoryError("invalid-document", objectKey, `The ${path} is not a JSON object.`);
    }
    return new Fields(value as Readonly<Record<string, unknown>>, objectKey, path);
  }

  /** Fails with `invalid-document`, naming a field. */
  fail(name: string, problem: string): never {
    throw new RepositoryError("invalid-document", this.objectKey, `The field ${this.path}.${name} ${problem}.`);
  }

  #take(name: string): unknown {
    this.#seen.add(name);
    return Object.hasOwn(this.#value, name) ? this.#value[name] : undefined;
  }

  has(name: string): boolean {
    return Object.hasOwn(this.#value, name);
  }

  /** A field that may be absent: read by `read` when present. */
  optional<T>(name: string, read: (name: string) => T): T | undefined {
    if (!this.has(name)) {
      this.#seen.add(name);
      return undefined;
    }
    return read(name);
  }

  string(name: string): string {
    const value = this.#take(name);
    if (typeof value !== "string" || value.length === 0) {
      this.fail(name, "is not a text");
    }
    return value;
  }

  /** A non-negative safe integer. */
  count(name: string): number {
    const value = this.#take(name);
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      this.fail(name, "is not a non-negative integer");
    }
    return value;
  }

  boolean(name: string): boolean {
    const value = this.#take(name);
    if (typeof value !== "boolean") {
      this.fail(name, "is not a boolean");
    }
    return value;
  }

  /** A text equal to one of the given ones. */
  oneOf<T extends string>(name: string, values: readonly T[]): T {
    const value = this.string(name);
    if (!(values as readonly string[]).includes(value)) {
      this.fail(name, `is not one of ${values.join(", ")}`);
    }
    return value as T;
  }

  /** A text read by a parser, whose own error is replaced: it could quote the text. */
  parsed<T>(name: string, parse: (text: string) => T): T {
    const text = this.string(name);
    try {
      return parse(text);
    } catch {
      return this.fail(name, "is malformed");
    }
  }

  time(name: string): Date {
    return this.parsed(name, parseTime);
  }

  object(name: string): Fields {
    return Fields.of(this.#take(name), this.objectKey, `${this.path}.${name}`);
  }

  timeRange(name: string): TimeRange {
    const fields = this.object(name);
    const start = fields.time("start");
    const end = fields.time("end");
    fields.end();
    try {
      return timeRange(start, end);
    } catch {
      return this.fail(name, "ends before it starts");
    }
  }

  /** The change times of a segment: an `end`, and a `start` that may be absent, never after the end. */
  changeTimes(name: string): ChangeTimes {
    const fields = this.object(name);
    const start = fields.optional("start", (field) => fields.time(field));
    const end = fields.time("end");
    fields.end();
    try {
      return changeTimes(end, start);
    } catch {
      return this.fail(name, "ends before it starts");
    }
  }

  /** Each element of an array that holds objects. */
  objects(name: string): Fields[] {
    const value = this.#take(name);
    if (!Array.isArray(value)) {
      this.fail(name, "is not a list");
    }
    return value.map((element, position) =>
      Fields.of(element, this.objectKey, `${this.path}.${name}[${String(position)}]`),
    );
  }

  /**
   * Ends the reading of the object.
   *
   * @throws {RepositoryError} `invalid-document` if it holds a field that was not read: one the format does not
   *   define.
   */
  end(): void {
    for (const name of Object.keys(this.#value)) {
      if (!this.#seen.has(name)) {
        throw new RepositoryError(
          "invalid-document",
          this.objectKey,
          `The ${this.path} holds a field the format does not define.`,
        );
      }
    }
  }
}

const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/** Writes an instant as the repository stores it: ISO 8601 in UTC, to the millisecond. */
export function writeTime(time: Date): string {
  if (Number.isNaN(time.getTime())) {
    throw new Error("Cannot write an invalid instant.");
  }
  return time.toISOString();
}

/** Reads an instant written by {@link writeTime}, and nothing else. */
export function parseTime(text: string): Date {
  const time = new Date(text);
  if (!TIME_PATTERN.test(text) || Number.isNaN(time.getTime()) || time.toISOString() !== text) {
    throw new Error("Not an instant of the repository: expected YYYY-MM-DDTHH:MM:SS.sssZ.");
  }
  return time;
}

/** Writes a time range as the repository stores it. */
export function writeTimeRange(range: TimeRange): { start: string; end: string } {
  return { start: writeTime(range.start), end: writeTime(range.end) };
}

/** Writes the change times of a segment, without `start` when they have none. */
export function writeChangeTimes(times: ChangeTimes): { start?: string; end: string } {
  return { ...(times.start === undefined ? {} : { start: writeTime(times.start) }), end: writeTime(times.end) };
}
