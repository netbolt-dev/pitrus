// The agent's log: one JSON object per line on the standard output, which the platform keeps as the container's
// logs. Secrets never reach it: the agent passes them as `Secret`s, which print as a placeholder, and every line is
// also scrubbed of the secret texts the agent knows (its keys, the databases' passwords, the addresses of its alert
// channel and heartbeat), so that a tool's message that quoted one would not leak it.

import { Secret } from "@pitrus/core";

export type LogLevel = "debug" | "info" | "warn" | "error";

/** What a line of the log carries besides its message. */
export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>;

/** Where the lines go. */
export type LogSink = (line: string) => void;

const REDACTED = "[secret]";
const LEVELS: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * The message of an error, as the log shows it: its own text, never an object dump, followed by what the storage's
 * provider said of it when the error carries that (`providerMessage`, scrubbed by the storage's adapter, and with the
 * rest of the line by the log).
 */
export function errorText(error: unknown): string {
  if (error instanceof Error) {
    const provider = (error as { readonly providerMessage?: unknown }).providerMessage;
    return typeof provider === "string" && provider !== ""
      ? `${error.message} The provider says: ${JSON.stringify(provider)}`
      : error.message;
  }
  return typeof error === "string" ? error : "an error that is not an Error";
}

/** The agent's log. */
export class Logger {
  readonly #secrets: string[];

  constructor(
    private readonly sink: LogSink = (line) => process.stdout.write(`${line}\n`),
    secrets: readonly Secret[] = [],
    private readonly fields: LogFields = {},
    private readonly level: LogLevel = "info",
  ) {
    // The longest first, so that a secret that holds another is replaced whole.
    this.#secrets = secrets
      .map((secret) => secret.reveal())
      .filter((text) => text.length >= 4)
      .sort((a, b) => b.length - a.length);
  }

  /** A logger whose lines also carry these fields. */
  with(fields: LogFields): Logger {
    const child = new Logger(this.sink, [], { ...this.fields, ...fields }, this.level);
    child.#secrets.push(...this.#secrets);
    return child;
  }

  debug(message: string, fields: LogFields = {}): void {
    this.#write("debug", message, fields);
  }

  info(message: string, fields: LogFields = {}): void {
    this.#write("info", message, fields);
  }

  warn(message: string, fields: LogFields = {}): void {
    this.#write("warn", message, fields);
  }

  error(message: string, fields: LogFields = {}): void {
    this.#write("error", message, fields);
  }

  #write(level: LogLevel, message: string, fields: LogFields): void {
    if (LEVELS[level] < LEVELS[this.level]) {
      return;
    }
    const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...this.fields, ...fields });
    this.sink(this.#scrub(line));
  }

  #scrub(line: string): string {
    let scrubbed = line;
    for (const secret of this.#secrets) {
      if (scrubbed.includes(secret)) {
        scrubbed = scrubbed.replaceAll(secret, REDACTED);
      }
      // JSON escapes some characters: a secret that holds one appears escaped in the line.
      const escaped = JSON.stringify(secret).slice(1, -1);
      if (escaped !== secret && scrubbed.includes(escaped)) {
        scrubbed = scrubbed.replaceAll(escaped, REDACTED);
      }
    }
    return scrubbed;
  }
}

/** Keeps the secrets of a value as `Secret`s, for the logger to scrub. */
export function secretsOf(...values: readonly (Secret | undefined)[]): Secret[] {
  return values.filter((value): value is Secret => value instanceof Secret);
}
