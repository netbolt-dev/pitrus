import type { AddressInfo } from "node:net";

import type { NestExpressApplication } from "@nestjs/platform-express";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import type { Database } from "./database/database.js";
import { DATABASE } from "./database/database.module.js";
import { auditLog } from "./database/schema.js";
import { config, ORIGIN, testResolver } from "./server.test-support.js";

// The address of a client, as the audit log and the limits per address take it (docs/adr/0039): X-Forwarded-For is
// read only from a trusted proxy. The tests' requests come from the loopback, which plays the proxy, or a peer.

let app: NestExpressApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A server whose trusted proxies are those given, a name resolving as `names` says. */
async function serverTrusting(trustProxy: string, names: Record<string, readonly string[]> = {}): Promise<string> {
  app = await createApp(
    { ...config, trustProxy },
    {
      logger: false,
      resolver: testResolver,
      proxyResolver: (name) => {
        const addresses = names[name];
        return addresses === undefined ? Promise.reject(new Error("ENOTFOUND")) : Promise.resolve(addresses);
      },
    },
  );
  await app.listen(0, "127.0.0.1");
  return `http://127.0.0.1:${String((app.getHttpServer().address() as AddressInfo).port)}`;
}

/** A refused setup token, which the audit log records with the address of its client. */
async function refusedFrom(base: string, forwardedFor: string): Promise<string | null | undefined> {
  const response = await fetch(`${base}/api/setup/options`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": forwardedFor },
    body: JSON.stringify({ setupToken: "not-the-setup-token-0123456789abcdef", name: "Eve" }),
  });
  expect(response.status).toBe(401);
  const rows = app?.get<Database>(DATABASE).select().from(auditLog).all() ?? [];
  return rows.at(-1)?.ipAddress;
}

/** The statuses of twelve wrong recovery codes, each from another address that the client claims. */
async function attemptsClaiming(base: string): Promise<number[]> {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 12; attempt++) {
    const response = await fetch(`${base}/api/sign-in/recovery-code`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": `203.0.113.${String(attempt + 1)}`,
      },
      body: JSON.stringify({ codes: ["AAAA-BBBB-CCCC-DDDD"] }),
    });
    statuses.push(response.status);
  }
  return statuses;
}

describe("the address of a client", () => {
  it("is the address of its peer, whatever X-Forwarded-For says, when the peer is not a trusted proxy", async () => {
    const base = await serverTrusting("10.0.1.7");
    expect(await refusedFrom(base, "203.0.113.9")).toBe("127.0.0.1");
    // Claiming another address each time gets round no limit.
    expect((await attemptsClaiming(base)).slice(10)).toEqual([429, 429]);
  });

  it("comes from X-Forwarded-For through the proxy named in the setting, once its name resolves to the peer", async () => {
    const base = await serverTrusting("proxy-of-the-platform", { "proxy-of-the-platform": ["127.0.0.1"] });
    expect(await refusedFrom(base, "203.0.113.9")).toBe("203.0.113.9");
  });

  it("takes the address the trusted proxy saw, not one that its client claims before it", async () => {
    const base = await serverTrusting("proxy-of-the-platform", { "proxy-of-the-platform": ["127.0.0.1"] });
    expect(await refusedFrom(base, "198.51.100.4, 203.0.113.9")).toBe("203.0.113.9");
  });

  it("is the peer's when the proxy's name does not resolve", async () => {
    const base = await serverTrusting("proxy-of-the-platform");
    expect(await refusedFrom(base, "203.0.113.9")).toBe("127.0.0.1");
  });
});
