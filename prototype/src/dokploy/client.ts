import type { paths } from "./schema.js";

// Dokploy's openapi.json types every route's inputs but none of its responses,
// so inputs are checked against the generated schema and responses come back
// as `unknown`, to be narrowed by the caller.

type Route = keyof paths;
type GetRoute = { [R in Route]: paths[R] extends { get: object } ? R : never }[Route];
type PostRoute = { [R in Route]: paths[R] extends { post: object } ? R : never }[Route];

type GetOperation<R extends GetRoute> = paths[R] extends { get: infer O } ? O : never;
type PostOperation<R extends PostRoute> = paths[R] extends { post: infer O } ? O : never;

export type QueryOf<R extends GetRoute> =
  GetOperation<R> extends { parameters: { query?: infer Q } } ? Q : never;
export type BodyOf<R extends PostRoute> =
  PostOperation<R> extends { requestBody?: { content: { "application/json": infer B } } } ? B : never;

export class DokployError extends Error {
  constructor(
    readonly route: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DokployError";
  }
}

export class DokployClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.#apiKey = apiKey;
  }

  async get<R extends GetRoute>(route: R, query?: QueryOf<R>): Promise<unknown> {
    const url = new URL(`${this.#baseUrl}/api${route}`);
    for (const [name, value] of Object.entries((query ?? {}) as Record<string, unknown>)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    return this.#send(route, url, { method: "GET" });
  }

  // Some routes, such as postgres.deploy, answer only once the work is done:
  // give them a longer timeout.
  async post<R extends PostRoute>(
    route: R,
    body: BodyOf<R>,
    options: { timeoutMs?: number } = {},
  ): Promise<unknown> {
    const url = new URL(`${this.#baseUrl}/api${route}`);
    return this.#send(route, url, { method: "POST", body: JSON.stringify(body) }, options.timeoutMs);
  }

  async #send(route: string, url: URL, init: RequestInit, timeoutMs = 30_000): Promise<unknown> {
    const response = await fetch(url, {
      ...init,
      headers: {
        accept: "application/json",
        "x-api-key": this.#apiKey,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new DokployError(route, response.status, errorMessage(text));
    }
    return text ? JSON.parse(text) : null;
  }
}

function errorMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "message" in parsed) {
      return String(parsed.message).slice(0, 200);
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return body.slice(0, 200);
}
