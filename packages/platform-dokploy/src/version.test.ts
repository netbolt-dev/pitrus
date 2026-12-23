import { Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { DokployClient, DokployError } from "./client.js";
import { readDokployVersion, releaseTag, supportsRelease } from "./version.js";

function client(answer: (() => Response) | Error): { client: DokployClient; requests: Request[] } {
  const requests: Request[] = [];
  const fake: typeof fetch = (input, init) => {
    requests.push(new Request(input, init));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer());
  };
  return {
    client: new DokployClient({ url: "https://panel.invalid/", apiKey: Secret.of("key-1"), fetch: fake }),
    requests,
  };
}

describe("the release of Dokploy", () => {
  it("supports the release the client was generated from, written either way", () => {
    expect(releaseTag("0.31.13")).toBe("v0.31.13");
    expect(supportsRelease("v0.31.13")).toBe(true);
    expect(supportsRelease("0.31.13")).toBe(true);
    expect(supportsRelease("0.31.12")).toBe(false);
  });

  it("reads the panel's release, and warns of one it does not support", async () => {
    const { client: supported, requests } = client(() => Response.json("v0.31.13"));
    expect(await readDokployVersion(supported)).toEqual({ release: "v0.31.13", supported: true });
    expect(requests[0]?.url).toBe("https://panel.invalid/api/settings.getDokployVersion");
    expect(requests[0]?.headers.get("x-api-key")).toBe("key-1");
    const { client: newer } = client(() => Response.json("v0.32.0"));
    expect(await readDokployVersion(newer)).toEqual({ release: "v0.32.0", supported: false });
  });
});

describe("the client", () => {
  it("fails with the route and Dokploy's message, never the key nor the address", async () => {
    const { client: refused } = client(() => Response.json({ message: "UNAUTHORIZED" }, { status: 401 }));
    const error = await refused.get("postgres.one", { postgresId: "p1" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DokployError);
    expect(String(error)).toContain("postgres.one: 401 UNAUTHORIZED");
    const { client: down } = client(new TypeError("fetch failed: https://panel.invalid key-1"));
    const failure = await down.post("postgres.deploy", { postgresId: "p1" }).catch((caught: unknown) => caught);
    expect(String(failure)).not.toContain("panel.invalid");
    expect(String(failure)).not.toContain("key-1");
  });

  it("sends a query's parameters and a body as JSON", async () => {
    const { client: ok, requests } = client(() => new Response(""));
    await ok.get("compose.readLogs", { composeId: "c1", containerId: "x", tail: 20 });
    await ok.post("compose.delete", { composeId: "c1", deleteVolumes: true });
    expect(requests[0]?.url).toBe("https://panel.invalid/api/compose.readLogs?composeId=c1&containerId=x&tail=20");
    expect(await requests[1]?.json()).toEqual({ composeId: "c1", deleteVolumes: true });
  });
});
