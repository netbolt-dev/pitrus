import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { OutboundAddressRefusedError, Secret, STRICT_OUTBOUND_RULE } from "@pitrus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DokployClient, DokployError } from "./client.js";
import { DokployPlatform } from "./platform.js";

// The rule of the outbound addresses at connection time (docs/adr/0028), against a real server on the machine's
// loopback: a production rule refuses it, by its literal address or by a name that resolves to it.

let server: Server;
let port: number;
let requests: number;
let redirect: boolean;

beforeEach(async () => {
  requests = 0;
  redirect = false;
  server = createServer((_request, response) => {
    requests += 1;
    if (redirect) {
      response.writeHead(302, { location: "http://169.254.169.254/latest" }).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify("v0.31.12"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
});

const apiKey = Secret.of("a key of the test");

describe("the Dokploy client under the rule of the outbound addresses", () => {
  it("refuses a panel at a literal loopback address before any call", () => {
    expect(
      () => new DokployClient({ url: `http://127.0.0.1:${String(port)}`, apiKey, outboundRule: STRICT_OUTBOUND_RULE }),
    ).toThrow(OutboundAddressRefusedError);
    expect(() =>
      new DokployPlatform({ url: "http://169.254.169.254", outboundRule: STRICT_OUTBOUND_RULE }).open(apiKey),
    ).toThrow(OutboundAddressRefusedError);
  });

  it("refuses a name that resolves to the loopback when it connects, and never reaches the server", async () => {
    const client = new DokployClient({
      url: `http://localhost:${String(port)}`,
      apiKey,
      outboundRule: STRICT_OUTBOUND_RULE,
    });
    const call = client.get("settings.getDokployVersion", {});
    await expect(call).rejects.toBeInstanceOf(OutboundAddressRefusedError);
    await expect(call).rejects.not.toThrow(String(port));
    expect(requests).toBe(0);
  });

  it("calls an address the rule allows, and never follows a redirect", async () => {
    const client = new DokployClient({
      url: `http://localhost:${String(port)}`,
      apiKey,
      outboundRule: { allowLoopback: true },
    });
    expect(await client.get("settings.getDokployVersion", {})).toBe("v0.31.12");
    redirect = true;
    const call = client.get("settings.getDokployVersion", {});
    await expect(call).rejects.toBeInstanceOf(DokployError);
    await expect(call).rejects.toMatchObject({ status: 302 });
    expect(requests).toBe(2);
  });
});
