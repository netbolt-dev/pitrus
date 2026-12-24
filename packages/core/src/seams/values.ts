// Value objects shared by the two seams (docs/adr/0005-platform-seam.md, docs/adr/0006-engine-seam.md): secrets that
// never show in a log, time ranges, and the deterministic names of what Pitrus creates on a platform.

const REDACTED = "[secret]";

/**
 * A secret text: a password, a key, a token. Converting it to a string or to JSON, or inspecting it, gives a
 * placeholder, so that it never reaches a log, an error or a test snapshot by accident. {@link Secret.reveal} gives
 * the text to the few places that must pass it on.
 */
export class Secret {
  readonly #text: string;

  private constructor(text: string) {
    this.#text = text;
  }

  /** Wraps a secret text. */
  static of(text: string): Secret {
    return new Secret(text);
  }

  /** The secret's text. Never log it: pass it only to what must hold or hand it over. */
  reveal(): string {
    return this.#text;
  }

  /** Whether two secrets hold the same text, without revealing either. */
  equals(other: Secret): boolean {
    return this.#text === other.#text;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  // Node.js calls this method to show the value in console.log and util.inspect; browsers ignore it.
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `Secret ${REDACTED}`;
  }
}

/** A span of time from one instant to another, both included, in UTC. A restore window is made of them. */
export interface TimeRange {
  readonly start: Date;
  readonly end: Date;
}

/**
 * Makes a time range.
 *
 * @throws If an instant is not a valid date, or the range ends before it starts.
 */
export function timeRange(start: Date, end: Date): TimeRange {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error("A time range needs two valid instants.");
  }
  if (end.getTime() < start.getTime()) {
    throw new Error("A time range cannot end before it starts.");
  }
  return Object.freeze({ start: new Date(start.getTime()), end: new Date(end.getTime()) });
}

declare const resourceNameBrand: unique symbol;

/**
 * The name Pitrus gives a resource it creates on a platform: a restored database, a job, an agent. Derived from
 * Pitrus's own identifiers only, so that a step interrupted between the creation and the recording of what it
 * created finds the resource again by its name instead of creating a second one.
 */
export type ResourceName = string & { readonly [resourceNameBrand]: true };

// Lower-case letters, digits and hyphens, starting with a letter and ending with a letter or a digit: what a host
// name label accepts (RFC 1123), and so what every platform accepts as a service name.
const NAME_PART = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_NAME_LENGTH = 63;

/** What a resource name is derived from. */
export interface ResourceNameParts {
  /** What the resource is for: `restore`, `activation`, `copy-back`, `agent`... */
  readonly purpose: string;
  /** The identifier of the database, the procedure or the agent the resource belongs to. */
  readonly owner: string;
  /** What tells resources of the same purpose and owner apart, such as the task of a job. */
  readonly detail?: string;
}

/**
 * The deterministic name of a resource: `pitrus-<purpose>-<owner>[-<detail>]`.
 *
 * @throws If a part holds anything but lower-case letters, digits and single hyphens, or the name would be longer
 *   than 63 characters.
 */
export function resourceName(parts: ResourceNameParts): ResourceName {
  const values = [parts.purpose, parts.owner, ...(parts.detail === undefined ? [] : [parts.detail])];
  for (const value of values) {
    if (!NAME_PART.test(value)) {
      throw new Error("A part of a resource name holds lower-case letters, digits and single hyphens only.");
    }
  }
  const name = ["pitrus", ...values].join("-");
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`A resource name holds at most ${String(MAX_NAME_LENGTH)} characters.`);
  }
  return name as ResourceName;
}

/**
 * Whether a name is of the form of those Pitrus gives what it creates on a platform, and finds again by it: a database
 * of the person's that took one could be mistaken for a restored database of Pitrus's, which a discard deletes.
 */
export function reservedName(name: string): boolean {
  return name.startsWith("pitrus-");
}

/** How many characters a name Pitrus derives for its own needs may add to a resource name: `--` and a word of 8. */
export const DERIVED_NAME_ROOM = 10;

const DERIVED_WORD = /^[a-z0-9]{1,8}$/u;

/**
 * The name of a resource an adapter creates for its own needs next to one the core named, such as a helper that
 * creates a data volume or a job that empties one: `<name>--<word>`. A resource name never holds two hyphens in a
 * row, so that a derived name never meets a name of the core. The core leaves {@link DERIVED_NAME_ROOM} characters for
 * it in the names of the procedures (`procedureResourceName`).
 *
 * @throws If the word is not 1 to 8 lower-case letters and digits, or the name would be longer than 63 characters.
 */
export function derivedResourceName(name: ResourceName, word: string): ResourceName {
  if (!DERIVED_WORD.test(word)) {
    throw new Error("The word of a derived name holds 1 to 8 lower-case letters and digits.");
  }
  const derived = `${name}--${word}`;
  if (derived.length > MAX_NAME_LENGTH) {
    throw new Error(`A resource name holds at most ${String(MAX_NAME_LENGTH)} characters.`);
  }
  return derived as ResourceName;
}
