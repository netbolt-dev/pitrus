// A client of Dokploy's API, typed by the routes generated from its openapi.json (src/generated/routes.ts). The
// inputs are checked against the generated types; the responses, which openapi.json does not describe, come back as
// `unknown`, narrowed where they are read (json.ts). Nothing secret reaches an error: neither the key, nor the
// address of the panel, nor what a route was given. A call Dokploy does not answer in time, or answers with 502, 503 or
// 504, is tried again a few times with a growing wait when trying it again cannot do it twice: every read, and the
// updates that set what they are given (`RETRIED_POSTS`). Creations, deployments, stops and deletions are never tried
// again here: the session looks whether a creation took place (session.ts), and a step resumed looks first.

import { lookup } from "node:dns";

import {
  guardLookup,
  OutboundAddressRefusedError,
  outboundAddressRefusal,
  type OutboundRule,
  type Secret,
} from "@pitrus/core";
import { Agent, fetch as undiciFetch } from "undici";

import type { DokployRoutes } from "./generated/routes.js";

/** A route of Dokploy's API, such as `postgres.one`. */
export type Route = keyof DokployRoutes;

/** The routes read with GET. */
export type GetRoute = { [R in Route]: DokployRoutes[R]["method"] extends "GET" ? R : never }[Route];

/** The routes called with POST. */
export type PostRoute = { [R in Route]: DokployRoutes[R]["method"] extends "POST" ? R : never }[Route];

/**
 * What routes take beyond what openapi.json describes: the one place where the adapter goes past the generated types.
 * Dokploy v0.31.12 validates `postgres.update` with its database schema made partial (`apiUpdatePostgres`), which takes
 * the shared memory size and the log driver, as the test Dokploy shows; openapi.json leaves both out. A release that
 * stops taking one drops it without an error (zod strips unknown keys): read the database back to know.
 */
export interface UndescribedInputs {
  readonly "postgres.update": {
    /** The size of the container's `/dev/shm`, in bytes, as text; Docker's default when empty. */
    readonly shmSize?: string | null;
    /** The container's log driver, as Docker's `LogDriver` of a Swarm task (`Name`, `Options`); Docker's default when null. */
    readonly logDriverSwarm?: unknown;
  };
}

/** What a route takes: the input openapi.json describes, and for a few routes `UndescribedInputs`. */
export type InputOf<R extends Route> = DokployRoutes[R]["input"] &
  (R extends keyof UndescribedInputs ? UndescribedInputs[R] : unknown);

/**
 * The only routes the adapter calls: none of `application.*`, so that the compiler holds the rule that Pitrus never
 * touches the user's applications. The live tests, which stand for the user too, use a client of every route.
 */
export const ADAPTER_ROUTES = [
  "settings.getDokployVersion",
  "project.all",
  "postgres.one",
  "postgres.create",
  "postgres.update",
  "postgres.deploy",
  "postgres.stop",
  "postgres.remove",
  "postgres.readLogs",
  "mounts.create",
  "mounts.update",
  "mounts.remove",
  "compose.one",
  "compose.create",
  "compose.update",
  "compose.deploy",
  "compose.delete",
  "compose.readLogs",
  "deployment.allByCompose",
  "docker.getContainersByAppNameMatch",
  // The remote servers the key's user may deploy to: `server.all` is refused to a member.
  "server.withSSHKey",
] as const satisfies readonly Route[];

/** A route the adapter calls. */
export type AdapterRoute = (typeof ADAPTER_ROUTES)[number];

/**
 * The calls with POST that the client tries again: each sets what it is given, so that a second call after a first that
 * took effect unseen changes nothing. A creation would make a second service, a deployment would run twice, and a
 * stop or a deletion answers with an error once done.
 */
export const RETRIED_POSTS: ReadonlySet<Route> = new Set<Route>(["postgres.update", "mounts.update", "compose.update"]);

/** The statuses of a Dokploy, or of the proxy in front of it, that is out of reach for a while. */
const PASSING_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** How a call is tried again. */
export interface DokployRetries {
  /** How many times a call is made at most, the first included. */
  readonly attempts: number;
  /** The wait before the second; each next waits twice as long. */
  readonly firstDelayMs: number;
}

/**
 * Four calls at most, after waits of 2, 4 and 8 seconds: some 14 seconds of waits beside the calls' own time, long
 * enough for a Dokploy that a burst of deployments slows down, short enough that a Dokploy gone fails the step soon.
 */
export const DEFAULT_RETRIES: DokployRetries = { attempts: 4, firstDelayMs: 2_000 };

/** A call to Dokploy that failed: the route, the HTTP status, and Dokploy's message, cut short. */
export class DokployError extends Error {
  readonly route: Route;
  readonly status: number;
  /** Dokploy's own message, cut to 200 characters. */
  readonly detail: string;

  constructor(route: Route, status: number, detail: string) {
    super(`Dokploy ${route}: ${String(status)} ${detail}`);
    this.name = "DokployError";
    this.route = route;
    this.status = status;
    this.detail = detail;
  }
}

/**
 * Whether a failure may pass: no answer in time or no connection (status 0), or a 502, 503 or 504. A refusal of the
 * rule of the outbound addresses is not one: it is never tried again.
 */
export function passingFailure(error: unknown): error is DokployError {
  return error instanceof DokployError && (error.status === 0 || PASSING_STATUSES.has(error.status));
}

/** What the client asks of `fetch`: the global one, undici's, or a test's. */
export type Fetch = (
  url: URL,
  init: {
    readonly method: string;
    readonly body?: string;
    readonly headers: Record<string, string>;
    readonly signal: AbortSignal;
    /** Never followed: a redirect could lead to an address the rule of the outbound addresses refuses. */
    readonly redirect?: "manual";
  },
) => Promise<{ readonly ok: boolean; readonly status: number; text(): Promise<string> }>;

/**
 * The connections of every client, without undici's own limits on the wait for an answer's headers and body (300
 * seconds each by default, in Node.js's `fetch` too): they would cut a route that answers once its work is done, such
 * as `postgres.stop` or `postgres.deploy`, before the call's timeout, which is then the only one.
 */
const DISPATCHER = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

/** The `fetch` of the clients, unless a test gives another. */
export const dokployFetch: Fetch = (url, init) => undiciFetch(url, { ...init, dispatcher: DISPATCHER });

/**
 * A `fetch` that connects only to the addresses the rule allows (docs/adr/0028): the address of the panel, checked
 * as written, then each address its name resolves to, at every connection, against a name that resolves elsewhere
 * later.
 *
 * @throws {@link OutboundAddressRefusedError} If the address of the panel is refused as written.
 */
export function guardedDokployFetch(url: string, rule: OutboundRule): Fetch {
  const panel = new URL(url);
  const refusal = outboundAddressRefusal(panel, rule);
  if (refusal !== undefined) {
    throw new OutboundAddressRefusedError(refusal);
  }
  const scheme = panel.protocol === "http:" ? "http:" : "https:";
  const dispatcher = new Agent({
    headersTimeout: 0,
    bodyTimeout: 0,
    connect: { lookup: guardLookup(lookup, scheme, rule) },
  });
  return (target, init) => undiciFetch(target, { ...init, dispatcher });
}

/** The refusal of the rule of the outbound addresses that an error stands for, or one of its causes. */
function refusalIn(error: unknown): OutboundAddressRefusedError | undefined {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth += 1) {
    if (current instanceof OutboundAddressRefusedError) {
      return current;
    }
  }
  return undefined;
}

/** What a client is made with. */
export interface DokployClientOptions {
  /** The address of the Dokploy panel, such as `https://dokploy.example.com`. */
  readonly url: string;
  readonly apiKey: Secret;
  /**
   * How long one call may take before it fails, unless the call says otherwise; a call tried again gets as long each
   * time. 30 seconds by default: a read answers in well under a second, and a Dokploy that takes longer is held up.
   */
  readonly timeoutMs?: number;
  /** How a call that fails for a while is tried again. `DEFAULT_RETRIES` by default. */
  readonly retries?: DokployRetries;
  /** Writes a line for each call tried again, without a secret. `console.warn` by default. */
  readonly log?: (line: string) => void;
  /** For tests: the wait between calls. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The `fetch` to use, for tests. undici's by default, without its limits on waiting (`DISPATCHER`). */
  readonly fetch?: Fetch;
  /**
   * The rule of the outbound addresses, which the client connects by unless a test gives its `fetch`: an address
   * refused fails the call with {@link OutboundAddressRefusedError}, never retried elsewhere.
   */
  readonly outboundRule?: OutboundRule;
}

const MESSAGE_LENGTH = 200;

/** Dokploy's message in an error response, cut short, or the HTTP reason. */
function errorMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "message" in parsed && typeof parsed.message === "string") {
      return parsed.message.slice(0, MESSAGE_LENGTH);
    }
  } catch {
    // Not JSON: the raw text follows.
  }
  return body.slice(0, MESSAGE_LENGTH);
}

/** A client of Dokploy's API for one key, limited to some routes: those of the adapter by default. */
export class DokployClient<Allowed extends Route = AdapterRoute> {
  readonly #base: string;
  readonly #apiKey: Secret;
  readonly #timeoutMs: number;
  readonly #fetch: Fetch;
  readonly #retries: DokployRetries;
  readonly #log: (line: string) => void;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(options: DokployClientOptions) {
    this.#base = `${options.url.replace(/\/+$/u, "")}/api/`;
    this.#apiKey = options.apiKey;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#retries = options.retries ?? DEFAULT_RETRIES;
    this.#log =
      options.log ??
      ((line) => {
        console.warn(line);
      });
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#fetch =
      options.fetch ??
      (options.outboundRule === undefined ? dokployFetch : guardedDokployFetch(options.url, options.outboundRule));
  }

  /** Reads a route. */
  async get<R extends Allowed & GetRoute>(route: R, input: InputOf<R>, timeoutMs?: number): Promise<unknown> {
    const url = new URL(route, this.#base);
    // Query parameters are strings, numbers and booleans (src/generated/routes.ts).
    for (const [name, value] of Object.entries(input as Record<string, string | number | boolean | undefined>)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    return this.#send(route, url, { method: "GET" }, timeoutMs);
  }

  /**
   * Calls a route. Some, such as `postgres.deploy`, answer only once their work is done: give them a longer timeout.
   */
  async post<R extends Allowed & PostRoute>(route: R, input: InputOf<R>, timeoutMs?: number): Promise<unknown> {
    const url = new URL(route, this.#base);
    return this.#send(route, url, { method: "POST", body: JSON.stringify(input) }, timeoutMs);
  }

  async #send(
    route: Route,
    url: URL,
    init: { readonly method: string; readonly body?: string },
    timeoutMs = this.#timeoutMs,
  ): Promise<unknown> {
    const retried = init.method === "GET" || RETRIED_POSTS.has(route);
    const { attempts, firstDelayMs } = this.#retries;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#once(route, url, init, timeoutMs);
      } catch (error) {
        if (!retried || attempt >= attempts || !passingFailure(error)) throw error;
        const wait = firstDelayMs * 2 ** (attempt - 1);
        // The route, the status and Dokploy's message only, as in the error itself: never the address or the input.
        this.#log(
          `${error.message}; tried again in ${String(Math.round(wait / 1000))} s (call ${String(attempt + 1)} of ` +
            `${String(attempts)}).`,
        );
        await this.#sleep(wait);
      }
    }
  }

  async #once(
    route: Route,
    url: URL,
    init: { readonly method: string; readonly body?: string },
    timeoutMs: number,
  ): Promise<unknown> {
    let response: Awaited<ReturnType<Fetch>>;
    try {
      response = await this.#fetch(url, {
        ...init,
        headers: {
          accept: "application/json",
          "x-api-key": this.#apiKey.reveal(),
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
    } catch (error) {
      const refusal = refusalIn(error);
      if (refusal !== undefined) {
        throw refusal;
      }
      // The cause may name the address of the panel: only its kind is kept.
      const kind = error instanceof Error ? error.name : "Error";
      throw new DokployError(route, 0, `no answer (${kind})`);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new DokployError(route, response.status, errorMessage(text));
    }
    if (text.length === 0) {
      return null;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
}
