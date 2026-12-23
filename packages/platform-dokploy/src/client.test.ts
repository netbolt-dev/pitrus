import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Secret } from "@pitrus/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADAPTER_ROUTES,
  DokployClient,
  type DokployClientOptions,
  DokployError,
  type Fetch,
  RETRIED_POSTS,
} from "./client.js";

/**
 * A server that answers `settings.getDokployVersion` after a delay, as Dokploy answers a route once its work is done: the
 * delay given, or a second for the first `slow` calls of the same `id`. It answers `compose.create` after a second,
 * always. It counts the calls of each `id`, and of each route.
 */
let server: Server;
let url: string;
const callsOf = new Map<string, number>();

beforeAll(async () => {
  server = createServer((request, response) => {
    const address = new URL(request.url ?? "/", "http://localhost");
    const id = address.searchParams.get("id") ?? address.pathname;
    const call = (callsOf.get(id) ?? 0) + 1;
    callsOf.set(id, call);
    const slow = Number(address.searchParams.get("slow") ?? "0");
    const delay =
      address.pathname.endsWith("compose.create") || call <= slow
        ? 1_000
        : Number(address.searchParams.get("delay") ?? "0");
    setTimeout(() => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify("v0.31.12"));
    }, delay);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("the client's own fetch", () => {
  it("waits for a slow answer as long as the call's timeout, and no longer", async () => {
    const client = new DokployClient({ url, apiKey: Secret.of("key"), retries: { attempts: 1, firstDelayMs: 0 } });
    // The route takes no input; the delay rides along as a query parameter of the test server.
    const slow = { delay: 1_500 } as unknown as Record<string, never>;
    expect(await client.get("settings.getDokployVersion", slow, 5_000)).toBe("v0.31.12");
    const cut = client.get("settings.getDokployVersion", slow, 300);
    await expect(cut).rejects.toBeInstanceOf(DokployError);
    await expect(cut).rejects.toMatchObject({ status: 0 });
  });
});

/** A client of the test server with a short timeout, whose waits between calls and log lines the test keeps. */
function patient(options: Partial<DokployClientOptions> = {}): {
  client: DokployClient;
  waits: number[];
  lines: string[];
} {
  const waits: number[] = [];
  const lines: string[] = [];
  const client = new DokployClient({
    url,
    apiKey: Secret.of("secret-key-of-the-test"),
    timeoutMs: 300,
    retries: { attempts: 4, firstDelayMs: 10 },
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    log: (line) => lines.push(line),
    ...options,
  });
  return { client, waits, lines };
}

/** The route takes no input: the test server's parameters ride along as query parameters. */
const asInput = (values: Record<string, string>): Record<string, never> => values as unknown as Record<string, never>;

describe("a call Dokploy does not answer in time", () => {
  it("is tried again, and takes the answer that comes", async () => {
    const { client, waits, lines } = patient();
    await expect(client.get("settings.getDokployVersion", asInput({ id: "once-slow", slow: "1" }))).resolves.toBe(
      "v0.31.12",
    );
    expect(callsOf.get("once-slow")).toBe(2);
    expect(waits).toEqual([10]);
    expect(lines).toEqual([
      "Dokploy settings.getDokployVersion: 0 no answer (TimeoutError); tried again in 0 s (call 2 of 4).",
    ]);
    // Neither the key nor the address of the panel.
    expect(lines.join("\n")).not.toMatch(/secret-key|127\.0\.0\.1/u);
  });

  it("fails after its last call, each wait twice the one before", async () => {
    const { client, waits, lines } = patient();
    const call = client.get("settings.getDokployVersion", asInput({ id: "always-slow", slow: "99" }));
    await expect(call).rejects.toMatchObject({ route: "settings.getDokployVersion", status: 0 });
    expect(callsOf.get("always-slow")).toBe(4);
    expect(waits).toEqual([10, 20, 40]);
    expect(lines).toHaveLength(3);
  });

  it("is never made again when it creates", async () => {
    const { client, waits, lines } = patient();
    const before = callsOf.get("/api/compose.create") ?? 0;
    const call = client.post("compose.create", {
      name: "pitrus-agent-agent-abc234",
      environmentId: "environment",
    });
    await expect(call).rejects.toMatchObject({ route: "compose.create", status: 0 });
    expect((callsOf.get("/api/compose.create") ?? 0) - before).toBe(1);
    expect(waits).toEqual([]);
    expect(lines).toEqual([]);
  });
});

describe("an answer of a Dokploy out of reach for a while", () => {
  /** A `fetch` that answers each call with the next status given, then 200. */
  function answering(...statuses: number[]): { fetch: Fetch; calls: string[] } {
    const calls: string[] = [];
    const fetch: Fetch = (target, init) => {
      calls.push(`${init.method} ${target.pathname}`);
      const status = statuses.shift() ?? 200;
      return Promise.resolve({
        ok: status < 300,
        status,
        text: () => Promise.resolve(JSON.stringify({ message: "m" })),
      });
    };
    return { fetch, calls };
  }

  it.each([502, 503, 504])("tries a read and an update again after %i", async (status) => {
    const read = answering(status);
    await patient({ fetch: read.fetch }).client.get("compose.one", { composeId: "c" });
    expect(read.calls).toHaveLength(2);
    const update = answering(status);
    await patient({ fetch: update.fetch }).client.post("compose.update", { composeId: "c", composeFile: "f" });
    expect(update.calls).toHaveLength(2);
  });

  it("never tries again after another error, nor a creation, a deployment or a deletion", async () => {
    const refused = answering(500);
    await expect(patient({ fetch: refused.fetch }).client.get("compose.one", { composeId: "c" })).rejects.toMatchObject(
      {
        status: 500,
      },
    );
    expect(refused.calls).toHaveLength(1);
    for (const route of ["compose.deploy", "compose.delete", "postgres.stop", "postgres.deploy"] as const) {
      const once = answering(503);
      const call = patient({ fetch: once.fetch }).client.post(route, {} as never);
      await expect(call).rejects.toMatchObject({ route, status: 503 });
      expect(once.calls).toHaveLength(1);
    }
  });
});

describe("the writes tried again", () => {
  it("are exactly postgres.update, mounts.update and compose.update; no other POST is made twice", async () => {
    expect([...RETRIED_POSTS].sort()).toEqual(["compose.update", "mounts.update", "postgres.update"]);
    const posts = [
      "postgres.create",
      "postgres.deploy",
      "postgres.stop",
      "postgres.remove",
      "mounts.create",
      "mounts.remove",
      "compose.create",
      "compose.deploy",
      "compose.delete",
    ] as const;
    for (const route of posts) {
      expect(ADAPTER_ROUTES).toContain(route);
      for (const status of [0, 502, 503, 504]) {
        const calls: string[] = [];
        const fetch: Fetch = (target, init) => {
          calls.push(`${init.method} ${target.pathname}`);
          if (status === 0) return Promise.reject(new Error("lost"));
          return Promise.resolve({ ok: false, status, text: () => Promise.resolve("{}") });
        };
        const client = new DokployClient({
          url: "https://dokploy.invalid",
          apiKey: Secret.of("k"),
          fetch,
          retries: { attempts: 4, firstDelayMs: 1 },
          sleep: () => Promise.resolve(),
          log: () => undefined,
        });
        await expect(client.post(route, {} as never)).rejects.toMatchObject({ route, status });
        expect(calls).toHaveLength(1);
      }
    }
  });
});
