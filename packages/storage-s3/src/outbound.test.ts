import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { OutboundAddressRefusedError, Secret, STRICT_OUTBOUND_RULE } from "@pitrus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { S3ObjectStorage, S3StorageError } from "./s3-object-storage.js";

// The rule of the outbound addresses at connection time (docs/adr/0028), against a real server on the machine's
// loopback: a production rule refuses it, by its literal address or by a name that resolves to it.

let server: Server;
let port: number;
let requests: string[];
let answer: (path: string) => { status: number; headers?: Record<string, string> };

beforeEach(async () => {
  requests = [];
  answer = () => ({ status: 404 });
  server = createServer((request, response) => {
    requests.push(request.url ?? "");
    const { status, headers } = answer(request.url ?? "");
    response.writeHead(status, headers).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
});

function storageAt(endpoint: string, allowLoopback: boolean): S3ObjectStorage {
  return new S3ObjectStorage({
    endpoint,
    region: "us-east-1",
    bucket: "backups",
    accessKey: Secret.of("ACCESS"),
    secretKey: Secret.of("SECRET"),
    retries: 0,
    outboundRule: { allowLoopback },
  });
}

describe("the rule of the outbound addresses", () => {
  it("refuses a literal address it never calls when the storage is made", () => {
    expect(() => storageAt(`http://127.0.0.1:${String(port)}`, false)).toThrow(OutboundAddressRefusedError);
    expect(() => storageAt("http://169.254.169.254", true)).toThrow(OutboundAddressRefusedError);
    expect(() => storageAt("http://203.0.113.5", false)).toThrow(OutboundAddressRefusedError);
  });

  it("refuses a name that resolves to such an address, before anything is sent, and does not try again", async () => {
    const storage = storageAt(`http://localhost:${String(port)}`, STRICT_OUTBOUND_RULE.allowLoopback);
    const refusal = await storage.stat("agent/state").catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(S3StorageError);
    expect((refusal as Error).message).toMatch(/an address Pitrus does not call/u);
    expect(requests).toEqual([]);
  });

  it("calls the machine's loopback when the rule allows it, for development", async () => {
    const storage = storageAt(`http://localhost:${String(port)}`, true);
    expect(await storage.stat("agent/state")).toBeUndefined();
    expect(requests).toEqual(["/backups/agent/state"]);
  });

  it("does not follow an answer that sends elsewhere", async () => {
    answer = () => ({ status: 307, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    const storage = storageAt(`http://127.0.0.1:${String(port)}`, true);
    await expect(storage.stat("agent/state")).rejects.toThrow(/HTTP 307/u);
    expect(requests).toEqual(["/backups/agent/state"]);
  });
});
