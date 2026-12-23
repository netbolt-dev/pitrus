import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type AlertRequest, OutboundAddressRefusedError, Secret, STRICT_OUTBOUND_RULE } from "@pitrus/core";
import { afterEach, describe, expect, it } from "vitest";

import type { StorageAccess } from "../settings/settings.service.js";
import { defaultMonitoringPorts, postAlert, sendAlert } from "./monitoring.ports.js";

// The sending of the interface's alerts (docs/adr/0023-monitoring.md) against a real HTTP server: no redirection
// followed, a bounded wait, and no error that repeats the channel's address, which carries its token.

const TOKEN = "token-of-the-channel-0123456789";
const REQUEST: AlertRequest = { contentType: "application/json", body: '{"kind":"agent-silent"}' };

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve();
    else
      server.close(() => {
        resolve();
      });
  });
  server = undefined;
});

/** A server whose answer the test chooses, and what it received. */
async function channel(
  answer: (path: string, respond: (status: number, headers?: Record<string, string>) => void) => void,
): Promise<{ url: (path: string) => Secret; received: string[] }> {
  const received: string[] = [];
  server = createServer((request, response) => {
    received.push(request.url ?? "");
    request.resume();
    answer(request.url ?? "", (status, headers = {}) => response.writeHead(status, headers).end());
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: (path) => Secret.of(`http://127.0.0.1:${String(port)}${path}`), received };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("It did not fail.");
}

describe("sending an alert", () => {
  it("posts the alert to the channel", async () => {
    const test = await channel((_, respond) => {
      respond(204);
    });
    await postAlert(test.url(`/hook/${TOKEN}`), REQUEST);
    expect(test.received).toEqual([`/hook/${TOKEN}`]);
  });

  it("follows no redirection, and does not repeat the address", async () => {
    const test = await channel((path, respond) => {
      respond(path.startsWith("/hook") ? 307 : 204, { location: "/elsewhere" });
    });
    const message = await failure(postAlert(test.url(`/hook/${TOKEN}`), REQUEST));
    expect(test.received).toEqual([`/hook/${TOKEN}`]);
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain("127.0.0.1");
  });

  it("gives up on a channel that does not answer, and does not repeat the address", async () => {
    const test = await channel(() => undefined);
    const started = Date.now();
    const message = await failure(postAlert(test.url(`/hook/${TOKEN}`), REQUEST, fetch, 100));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(message).toBe("The alert did not reach the channel's address.");
  });

  it("tells the status of a refusal, and not the address", async () => {
    const test = await channel((_, respond) => {
      respond(404);
    });
    const message = await failure(postAlert(test.url(`/hook/${TOKEN}`), REQUEST));
    expect(message).toBe("The channel's address answered the alert with the status 404.");
  });
});

describe("an alert of the interface, sent where the rule of outbound addresses allows", () => {
  it("never reaches an address the rule refuses, written as is or behind a name, and never names it", async () => {
    const target = await channel((_, respond) => {
      respond(204);
    });
    const literal = target.url(`/hook/${TOKEN}`);
    const named = Secret.of(literal.reveal().replace("127.0.0.1", "localhost"));
    for (const url of [literal, named]) {
      const error = await sendAlert(url, REQUEST, STRICT_OUTBOUND_RULE).then(
        () => undefined,
        (failure: unknown) => failure as Error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).not.toContain(TOKEN);
      expect(error?.message).not.toContain("127.0.0.1");
    }
    expect(target.received).toEqual([]);
    // Where the rule allows the machine's own addresses, as in development, the alert arrives.
    await sendAlert(named, REQUEST, { ...STRICT_OUTBOUND_RULE, allowLoopback: true });
    expect(target.received).toEqual([`/hook/${TOKEN}`]);
  });
});

describe("the monitoring's ports of a deployed server", () => {
  it("give the storage the rule of the outbound addresses", () => {
    const access = {
      endpoint: "http://169.254.169.254",
      region: "eu-west-1",
      bucket: "pitrus-test",
      prefix: "pitrus",
      pathStyle: true,
      accessKeyId: "access-key-of-the-test",
      secretAccessKey: Secret.of("secret-key-of-the-test"),
    } as StorageAccess;
    expect(() => defaultMonitoringPorts().storage(access, STRICT_OUTBOUND_RULE)).toThrow(OutboundAddressRefusedError);
  });

  it("send the alerts under the rule of the outbound addresses", async () => {
    const target = await channel((_, respond) => {
      respond(204);
    });
    await expect(
      defaultMonitoringPorts().send(target.url(`/hook/${TOKEN}`), REQUEST, STRICT_OUTBOUND_RULE),
    ).rejects.toThrow(Error);
    expect(target.received).toEqual([]);
  });
});
