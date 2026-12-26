// The agent's failure alerts and its heartbeat (architecture, section 3.6; docs/adr/0017). Failures only, never a
// message of success: a failure becomes an alert once it has lasted past its threshold, so that a database that
// restarts, or an agent that starts before its databases, alerts no one. An alert names the database and the kind of
// failure in neutral words; it never carries an error's message, which could quote an address or a tool's output.

import {
  AGENT_ALERT_KINDS,
  type AgentAlertKind,
  type AgentId,
  type AlertFormat,
  alertRequest,
  type DatabaseId,
  type Secret,
} from "@pitrus/core";

import { errorText, type Logger } from "./log.js";

/** The kinds of failure the agent alerts on (docs/adr/0023-monitoring.md). */
export type FailureKind = AgentAlertKind;

/** Sends a request; replaced in the tests. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 15_000;

/** Sends a request to an address that is a secret: no error repeats the address, and no redirection is followed. */
export async function call(fetcher: Fetch, url: Secret, init: RequestInit): Promise<void> {
  let response: Response;
  try {
    response = await fetcher(url.reveal(), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error("The request did not reach the address.");
  }
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`The address answered with the status ${String(response.status)}.`);
  }
}

/** An alert waiting to be sent: it goes again until the channel takes it. */
interface PendingAlert {
  readonly key: string;
  readonly alert: Parameters<typeof alertRequest>[0];
}

/** What the agent keeps of its alerts across restarts. */
export interface AlertMemory {
  /** Since when each failure goes on, in milliseconds since the epoch. */
  readonly since: Readonly<Record<string, number>>;
  /** When the channel took the latest alert of each failure. */
  readonly sent: Readonly<Record<string, number>>;
  /** Alerts the channel has not taken yet. */
  readonly pending: readonly { readonly key: string; readonly alert: Record<string, unknown> }[];
}

/** Where the memory of the alerts is kept; the agent's volume, or nothing in some tests. */
export interface AlertKeeping {
  load(): Promise<AlertMemory | undefined>;
  save(memory: AlertMemory): Promise<void>;
}

/** Where alerts go, and when a failure becomes one. */
export interface AlertOptions {
  readonly agent: AgentId;
  readonly url?: Secret;
  /** The shape of the channel at the address: plain JSON by default. */
  readonly format?: AlertFormat;
  readonly fetch?: Fetch;
  /** How long a failure lasts before it alerts. */
  readonly after: number;
  /** How long before the same failure of the same database alerts again. */
  readonly repeat: number;
  /** The first wait before an alert the channel refused goes again, doubled at each refusal up to `retryMax`. */
  readonly retryMin?: number;
  readonly retryMax?: number;
  readonly keeping?: AlertKeeping;
  readonly now?: () => Date;
}

const RETRY_MIN = 30_000;
const RETRY_MAX = 30 * 60_000;

/**
 * Turns failures that last into alerts. An alert counts as sent once the channel took it: until then it goes again,
 * after a wait that grows, even when its failure is over, so that a lost or missing part of the log is always told.
 * What it remembers (since when a failure goes on, when its alert went, what waits) is kept on the agent's volume, so
 * that a restart neither sends again the alerts of failures that go on nor starts their threshold over.
 */
export class Alerts {
  readonly #since = new Map<string, number>();
  readonly #sent = new Map<string, number>();
  readonly #pending = new Map<string, PendingAlert>();
  readonly #fetch: Fetch;
  readonly #now: () => Date;
  #retries = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #sending: Promise<void> | undefined;
  #saving: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(
    private readonly options: AlertOptions,
    private readonly log: Logger,
  ) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Reads what the agent kept of its alerts, and sends those that waited. Each entry is read for itself: one the agent
   * does not understand, as one a later version wrote, is left out, never a reason not to start. Since when a failure
   * goes on and when its alert went are kept only for the databases of the settings, and only when the agent stopped
   * for less than the threshold: `aliveAt` is when it last recorded a state, which it does every `aliveEvery`. After a
   * longer stop nothing says the failure went on, and a failure seen again is a new one. The alerts that wait go in
   * any case.
   */
  async restore(
    context: {
      readonly databases?: readonly DatabaseId[];
      readonly aliveAt?: Date | undefined;
      readonly aliveEvery?: number;
    } = {},
  ): Promise<void> {
    let memory: unknown;
    try {
      memory = await this.options.keeping?.load();
    } catch (error) {
      this.log.warn("The memory of the alerts could not be read", { error: errorText(error) });
    }
    const read = readMemory(memory);
    if (read.left > 0) {
      this.log.warn("Part of the memory of the alerts was not understood, and is left out", { entries: read.left });
    }
    const known = context.databases === undefined ? undefined : new Set<string>(context.databases);
    const aliveAt = context.aliveAt?.getTime();
    const wentOn =
      aliveAt !== undefined && this.#now().getTime() - aliveAt <= this.options.after + (context.aliveEvery ?? 0);
    const kept = (key: string): boolean =>
      wentOn && (known === undefined || databaseOf(key) === "" || known.has(databaseOf(key)));
    for (const [key, time] of read.since) if (kept(key)) this.#since.set(key, time);
    for (const [key, time] of read.sent) if (kept(key)) this.#sent.set(key, time);
    for (const item of read.pending) this.#pending.set(item.key, item);
    this.#save();
    this.#flush();
  }

  /** Stops sending; what waits stays kept for the next start. */
  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#retry);
    await this.#sending;
    await this.#saving;
  }

  /**
   * Records that a failure goes on. It alerts once it has lasted past the threshold, or at once with `now`, then
   * again only after the repeat interval.
   */
  failing(
    kind: FailureKind,
    database: { readonly id: DatabaseId; readonly name?: string } | undefined,
    options: { readonly now?: boolean; readonly error?: unknown } = {},
  ): void {
    const key = `${database?.id ?? ""}/${kind}`;
    const time = this.#now().getTime();
    const known = this.#since.get(key);
    // A clock set back: the failure counts from now, rather than waiting for the clock to catch up.
    const since = Math.min(known ?? time, time);
    if (since !== known) {
      this.#since.set(key, since);
      this.#save();
    }
    if (options.now !== true && time - since < this.options.after) {
      return;
    }
    const sent = this.#sent.get(key);
    // A clock set back counts as a repeat interval passed: the alert goes, rather than waiting for the clock.
    if (sent !== undefined && time - sent < this.options.repeat && time >= sent) {
      return;
    }
    if (this.#pending.has(key)) {
      return;
    }
    this.log.error("Alert", {
      kind,
      ...(database === undefined ? {} : { database: database.id }),
      ...(options.error === undefined ? {} : { error: errorText(options.error) }),
    });
    if (this.options.url === undefined) {
      // No channel: the journal alone tells it, once per repeat interval.
      this.#sent.set(key, time);
      this.#save();
      return;
    }
    this.#pending.set(key, {
      key,
      alert: {
        kind,
        agent: this.options.agent,
        ...(database === undefined ? {} : { database: database.id }),
        ...(database?.name === undefined ? {} : { databaseName: database.name }),
        time: new Date(time),
      },
    });
    this.#save();
    this.#retries = 0;
    this.#flush();
  }

  /** Records that a failure is over: it alerts again only after it has lasted once more. */
  resolved(kind: FailureKind, database: { readonly id: DatabaseId } | undefined): void {
    const key = `${database?.id ?? ""}/${kind}`;
    if (!this.#since.has(key) && !this.#sent.has(key)) {
      return;
    }
    this.#since.delete(key);
    this.#sent.delete(key);
    this.#save();
  }

  /** Sends what waits, one alert after the other; after a refusal, tries again later. */
  #flush(): void {
    if (this.#closed || this.#sending !== undefined || this.#pending.size === 0) {
      return;
    }
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#sending = this.#sendPending().finally(() => {
      this.#sending = undefined;
    });
  }

  /** Sends what waits until nothing does, those raised while it sends included, or until the channel refuses. */
  async #sendPending(): Promise<void> {
    const url = this.options.url;
    if (url === undefined) return;
    for (;;) {
      const pending = this.#pending.values().next().value;
      if (pending === undefined || this.#closed) return;
      const request = alertRequest(pending.alert, this.options.format ?? "json");
      try {
        await call(this.#fetch, url, {
          method: "POST",
          headers: { "content-type": request.contentType },
          body: request.body,
        });
      } catch (error) {
        this.log.warn("The alert could not be sent", { kind: pending.alert.kind, error: errorText(error) });
        this.#retries++;
        const wait = Math.min(
          (this.options.retryMin ?? RETRY_MIN) * 2 ** (this.#retries - 1),
          this.options.retryMax ?? RETRY_MAX,
        );
        // Once closed, the timer finds nothing to do: what waits stays kept for the next start.
        this.#retry = setTimeout(() => {
          this.#flush();
        }, wait);
        this.#retry.unref();
        return;
      }
      this.#pending.delete(pending.key);
      // The failure may be over already: then it alerts again only once it lasts once more.
      if (this.#since.has(pending.key)) this.#sent.set(pending.key, this.#now().getTime());
      this.#retries = 0;
      this.#save();
    }
  }

  /** Keeps the memory, one write after the other, the latest last. */
  #save(): void {
    const keeping = this.options.keeping;
    if (keeping === undefined) return;
    const memory: AlertMemory = {
      since: Object.fromEntries(this.#since),
      sent: Object.fromEntries(this.#sent),
      pending: [...this.#pending.values()].map((item) => ({
        key: item.key,
        alert: { ...item.alert, time: item.alert.time.toISOString() },
      })),
    };
    this.#saving = this.#saving
      .then(() => keeping.save(memory))
      .catch((error: unknown) => {
        this.log.warn("The memory of the alerts could not be written", { error: errorText(error) });
      });
  }
}

/** The database of a failure's key (`database/kind`); empty for a failure of the agent's own. */
function databaseOf(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash < 0 ? "" : key.slice(0, slash);
}

/** A record of `name: object`, or undefined when the value is not one. */
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The memory read back from the agent's volume, entry by entry, with the number of entries left out. */
function readMemory(value: unknown): {
  readonly since: Map<string, number>;
  readonly sent: Map<string, number>;
  readonly pending: readonly PendingAlert[];
  readonly left: number;
} {
  let left = 0;
  const memory = record(value);
  if (value !== undefined && memory === undefined) left++;
  const times = (field: unknown): Map<string, number> => {
    const read = new Map<string, number>();
    for (const [key, time] of Object.entries(record(field) ?? {})) {
      if (typeof time === "number" && Number.isFinite(time)) read.set(key, time);
      else left++;
    }
    return read;
  };
  const since = times(memory?.since);
  const sent = times(memory?.sent);
  const items: unknown[] = Array.isArray(memory?.pending) ? memory.pending : [];
  if (memory?.pending !== undefined && !Array.isArray(memory.pending)) left++;
  const pending = items.flatMap((item): PendingAlert[] => {
    const entry = record(item);
    const fields = record(entry?.alert);
    const alert = fields === undefined ? undefined : readAlert(fields);
    if (typeof entry?.key !== "string" || alert === undefined) {
      left++;
      return [];
    }
    return [{ key: entry.key, alert }];
  });
  return { since, sent, pending, left };
}

/** An alert read back from the agent's volume, or undefined when it is not one. */
function readAlert(value: Record<string, unknown>): PendingAlert["alert"] | undefined {
  const { kind, agent, database, databaseName, time } = value;
  if (typeof kind !== "string" || !(AGENT_ALERT_KINDS as readonly string[]).includes(kind)) return undefined;
  if (typeof agent !== "string" || typeof time !== "string") return undefined;
  const at = new Date(time);
  if (Number.isNaN(at.getTime())) return undefined;
  return {
    kind: kind as FailureKind,
    agent: agent as AgentId,
    ...(typeof database === "string" ? { database: database as DatabaseId } : {}),
    ...(typeof databaseName === "string" ? { databaseName } : {}),
    time: at,
  };
}
