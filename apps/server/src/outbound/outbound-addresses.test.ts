import { describe, expect, it } from "vitest";

import { config } from "../server.test-support.js";
import { OutboundAddresses, type Resolver } from "./outbound-addresses.js";

const NAMES: Record<string, readonly string[]> = {
  "s3.example.com": ["203.0.113.10", "2001:db8::10"],
  dokploy: ["10.0.1.2"],
  "metadata.example.com": ["169.254.169.254"],
  "mixed.example.com": ["10.0.0.3", "203.0.113.10"],
  localhost: ["127.0.0.1", "::1"],
};

const resolver: Resolver = (hostname) => {
  const found = NAMES[hostname];
  return found === undefined ? Promise.reject(new Error("ENOTFOUND")) : Promise.resolve(found);
};

async function codeOf(check: Promise<void>): Promise<string | undefined> {
  try {
    await check;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe("the check of an address when it is saved", () => {
  const strict = new OutboundAddresses(config, resolver);

  it("follows each address the name resolves to", async () => {
    expect(await codeOf(strict.check("https://s3.example.com"))).toBeUndefined();
    expect(await codeOf(strict.check("http://dokploy:3000"))).toBeUndefined();
    expect(await codeOf(strict.check("https://metadata.example.com/latest"))).toBe("outbound_address_refused");
    expect(await codeOf(strict.check("http://s3.example.com"))).toBe("outbound_address_in_clear");
    expect(await codeOf(strict.check("http://mixed.example.com"))).toBe("outbound_address_in_clear");
    expect(await codeOf(strict.check("https://localhost:9000"))).toBe("outbound_address_refused");
  });

  it("keeps a name that does not resolve from the server", async () => {
    expect(await codeOf(strict.check("http://garage.internal:3900"))).toBeUndefined();
  });

  it("calls a public host over http only when the setting lists it, and no other host", async () => {
    expect(await codeOf(strict.check("http://203.0.113.7:3000"))).toBe("outbound_address_in_clear");
    const development = new OutboundAddresses(
      { ...config, clearOutboundHosts: ["203.0.113.7", "s3.example.com"] },
      resolver,
    );
    expect(await codeOf(development.check("http://203.0.113.7:3000"))).toBeUndefined();
    expect(await codeOf(development.check("http://s3.example.com"))).toBeUndefined();
    expect(await codeOf(development.check("http://203.0.113.8:3000"))).toBe("outbound_address_in_clear");
    expect(await codeOf(development.check("http://mixed.example.com"))).toBe("outbound_address_in_clear");
  });

  it("allows loopback in development only", async () => {
    const development = new OutboundAddresses({ ...config, allowLoopbackAddresses: true }, resolver);
    expect(await codeOf(development.check("http://localhost:9000"))).toBeUndefined();
    expect(await codeOf(development.check("http://127.0.0.1:9000"))).toBeUndefined();
    expect(await codeOf(development.check("https://metadata.example.com"))).toBe("outbound_address_refused");
  });
});
