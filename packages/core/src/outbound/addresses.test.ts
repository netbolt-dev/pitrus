import { describe, expect, it } from "vitest";

import {
  addressKind,
  guardLookup,
  type LookupAddress,
  type LookupFunction,
  OutboundAddressRefusedError,
  outboundAddressRefusal,
  resolvedAddressRefusal,
  STRICT_OUTBOUND_RULE,
} from "./addresses.js";

const DEVELOPMENT = { allowLoopback: true };

describe("the kind of an address", () => {
  it.each([
    ["8.8.8.8", "public"],
    ["203.0.113.5", "public"],
    ["10.0.1.4", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["172.32.0.1", "public"],
    ["192.168.1.1", "private"],
    ["100.64.0.1", "private"],
    ["100.127.255.255", "private"],
    ["100.128.0.1", "public"],
    ["127.0.0.1", "loopback"],
    ["127.255.0.9", "loopback"],
    ["169.254.169.254", "link-local"],
    ["100.100.100.200", "metadata"],
    ["100.100.100.201", "private"],
    ["fd00:ec2::254", "metadata"],
    ["[fd00:ec2::254]", "metadata"],
    ["fd00:ec2::253", "private"],
    ["::ffff:100.100.100.200", "metadata"],
    ["0.0.0.0", "unspecified"],
    ["0.1.2.3", "unspecified"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.250", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"],
  ])("classifies the IPv4 address %s as %s", (address, kind) => {
    expect(addressKind(address)).toBe(kind);
  });

  it.each([
    ["2606:4700::1111", "public"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["[::1]", "loopback"],
    ["0:0:0:0:0:0:0:1", "loopback"],
    ["fe80::1", "link-local"],
    ["fe80::1%eth0", "link-local"],
    ["febf::1", "link-local"],
    ["fec0::1", "reserved"],
    ["fd12:3456::1", "private"],
    ["fc00::1", "private"],
    ["ff02::1", "multicast"],
    // IPv4 addresses carried in IPv6 ones: mapped, compatible, NAT64, 6to4.
    ["::ffff:169.254.169.254", "link-local"],
    ["::ffff:a9fe:a9fe", "link-local"],
    ["[::ffff:127.0.0.1]", "loopback"],
    ["::ffff:10.0.0.1", "private"],
    ["::ffff:8.8.8.8", "public"],
    ["::127.0.0.1", "loopback"],
    ["64:ff9b::a9fe:a9fe", "link-local"],
    ["64:ff9b::8.8.8.8", "public"],
    ["2002:a9fe:a9fe::1", "link-local"],
    ["2002:0a00:0001::", "private"],
  ])("classifies the IPv6 address %s as %s", (address, kind) => {
    expect(addressKind(address)).toBe(kind);
  });

  it.each(["dokploy", "s3.example.com", "1.2.3", "1.2.3.4.5", "01.2.3.4", "256.1.1.1", "1::2::3", "1:2:3:4:5:6:7:8:9"])(
    "finds no address in %s",
    (text) => {
      expect(addressKind(text)).toBeUndefined();
    },
  );
});

describe("the refusal of an outbound address", () => {
  it("lets https go to public and private addresses, and to any name", () => {
    for (const address of [
      "https://s3.example.com",
      "https://8.8.8.8/",
      "https://10.0.0.5:9000",
      "https://[fd00::5]/",
      "https://dokploy:3000",
    ]) {
      expect(outboundAddressRefusal(address, STRICT_OUTBOUND_RULE)).toBeUndefined();
    }
  });

  it("lets http go only to a private address, or to a name resolved later", () => {
    expect(outboundAddressRefusal("http://dokploy:3000", STRICT_OUTBOUND_RULE)).toBeUndefined();
    expect(outboundAddressRefusal("http://10.0.1.7:3000", STRICT_OUTBOUND_RULE)).toBeUndefined();
    expect(outboundAddressRefusal("http://100.101.102.103", STRICT_OUTBOUND_RULE)).toBeUndefined();
    expect(outboundAddressRefusal("http://203.0.113.5:3000", STRICT_OUTBOUND_RULE)).toEqual({
      reason: "address-in-clear",
    });
    expect(outboundAddressRefusal("http://[2606:4700::1111]", STRICT_OUTBOUND_RULE)).toEqual({
      reason: "address-in-clear",
    });
  });

  it("never calls loopback, link-local or the other special addresses, whatever the scheme", () => {
    for (const address of [
      "https://127.0.0.1:3000",
      "http://169.254.169.254/latest/meta-data/",
      "https://[::ffff:169.254.169.254]/",
      "https://[fe80::1]/",
      "https://0.0.0.0/",
      "https://[::]/",
      "https://224.0.0.1/",
      // The metadata services in private ranges: Alibaba Cloud's, in the shared space, and AWS's in IPv6.
      "http://100.100.100.200/latest/meta-data/",
      "https://100.100.100.200/",
      "http://[fd00:ec2::254]/latest/meta-data/",
    ]) {
      expect(outboundAddressRefusal(address, STRICT_OUTBOUND_RULE)?.reason).toBe("address-refused");
    }
    // The URL parser writes other forms of an IPv4 address in dotted decimal: they are refused as well.
    expect(outboundAddressRefusal("http://0x7f.1/", STRICT_OUTBOUND_RULE)).toEqual({
      reason: "address-refused",
      kind: "loopback",
    });
    expect(outboundAddressRefusal("http://2852039166/", STRICT_OUTBOUND_RULE)).toEqual({
      reason: "address-refused",
      kind: "link-local",
    });
  });

  it("calls loopback only when the rule allows it, for development", () => {
    expect(outboundAddressRefusal("http://127.0.0.1:9000", DEVELOPMENT)).toBeUndefined();
    expect(outboundAddressRefusal("http://[::1]:9000", DEVELOPMENT)).toBeUndefined();
    expect(outboundAddressRefusal("http://169.254.169.254", DEVELOPMENT)?.reason).toBe("address-refused");
  });

  it("calls a public host in clear only when the rule lists it, for development", () => {
    const listed = { ...STRICT_OUTBOUND_RULE, clearHosts: ["203.0.113.7", "panel.example.com", "2001:db8::7"] };
    expect(outboundAddressRefusal("http://203.0.113.7:3000", STRICT_OUTBOUND_RULE)).toEqual({
      reason: "address-in-clear",
    });
    expect(outboundAddressRefusal("http://203.0.113.7:3000", listed)).toBeUndefined();
    expect(outboundAddressRefusal("http://[2001:DB8::7]:3000", listed)).toBeUndefined();
    // Any other host stays refused in clear, and the other refusals stand.
    expect(outboundAddressRefusal("http://203.0.113.8:3000", listed)).toEqual({ reason: "address-in-clear" });
    expect(outboundAddressRefusal("http://169.254.169.254", { ...listed, clearHosts: ["169.254.169.254"] })).toEqual({
      reason: "address-refused",
      kind: "link-local",
    });
    expect(outboundAddressRefusal("https://203.0.113.8", listed)).toBeUndefined();
  });

  it("refuses what is not http or https", () => {
    for (const address of ["ftp://s3.example.com", "file:///etc/passwd", "not an address", "javascript:alert(1)"]) {
      expect(outboundAddressRefusal(address, STRICT_OUTBOUND_RULE)).toEqual({ reason: "address-scheme" });
    }
  });

  it("refuses an answer of a resolver that is not an address", () => {
    expect(resolvedAddressRefusal("s3.example.com", "https:", STRICT_OUTBOUND_RULE)?.reason).toBe("address-refused");
  });
});

function resolverOf(answers: Record<string, readonly string[]>): LookupFunction {
  return (hostname, options, callback) => {
    const addresses = answers[hostname];
    if (addresses === undefined) {
      callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" }), "");
      return;
    }
    const all: LookupAddress[] = addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
    if ((options as { all?: boolean }).all === true) {
      callback(null, all);
    } else {
      callback(null, all[0]?.address ?? "", all[0]?.family);
    }
  };
}

function resolve(lookup: LookupFunction, hostname: string, all: boolean): Promise<unknown> {
  return new Promise((done, fail) => {
    lookup(hostname, { all }, (error, address) => {
      if (error === null) {
        done(address);
      } else {
        fail(error);
      }
    });
  });
}

describe("a guarded resolver", () => {
  const resolver = resolverOf({
    "s3.example.com": ["203.0.113.10", "2001:db8::10"],
    dokploy: ["10.0.1.2"],
    "rebound.example.com": ["169.254.169.254"],
    "mixed.example.com": ["203.0.113.10", "10.0.0.3"],
    "hidden.example.com": ["203.0.113.10", "169.254.169.254"],
    localhost: ["127.0.0.1", "::1"],
  });

  it("gives the addresses of an allowed name, one or all", async () => {
    const https = guardLookup(resolver, "https:", STRICT_OUTBOUND_RULE);
    expect(await resolve(https, "s3.example.com", false)).toBe("203.0.113.10");
    expect(await resolve(https, "s3.example.com", true)).toEqual([
      { address: "203.0.113.10", family: 4 },
      { address: "2001:db8::10", family: 6 },
    ]);
    expect(await resolve(guardLookup(resolver, "http:", STRICT_OUTBOUND_RULE), "dokploy", true)).toEqual([
      { address: "10.0.1.2", family: 4 },
    ]);
  });

  it("refuses a name that resolves to a refused address, without naming it", async () => {
    const https = guardLookup(resolver, "https:", STRICT_OUTBOUND_RULE);
    const refusal = await resolve(https, "rebound.example.com", true).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(OutboundAddressRefusedError);
    expect((refusal as OutboundAddressRefusedError).refusal).toEqual({ reason: "address-refused", kind: "link-local" });
    expect((refusal as Error).message).not.toContain("169.254");
    await expect(resolve(https, "localhost", false)).rejects.toBeInstanceOf(OutboundAddressRefusedError);
    // Every address given is checked, not the first only: a connection may go to any of them.
    await expect(resolve(https, "hidden.example.com", true)).rejects.toBeInstanceOf(OutboundAddressRefusedError);
    expect(await resolve(guardLookup(resolver, "https:", DEVELOPMENT), "localhost", false)).toBe("127.0.0.1");
  });

  it("refuses http when any address of the name is public", async () => {
    const http = guardLookup(resolver, "http:", STRICT_OUTBOUND_RULE);
    const refusal = await resolve(http, "mixed.example.com", true).catch((error: unknown) => error);
    expect((refusal as OutboundAddressRefusedError).refusal).toEqual({ reason: "address-in-clear" });
  });

  it("lets a listed name resolve to a public address in clear, and no other name", async () => {
    const http = guardLookup(resolver, "http:", { ...STRICT_OUTBOUND_RULE, clearHosts: ["S3.example.com."] });
    expect(await resolve(http, "s3.example.com", false)).toBe("203.0.113.10");
    const refusal = await resolve(http, "mixed.example.com", true).catch((error: unknown) => error);
    expect((refusal as OutboundAddressRefusedError).refusal).toEqual({ reason: "address-in-clear" });
  });

  it("passes the resolver's own errors on", async () => {
    const https = guardLookup(resolver, "https:", STRICT_OUTBOUND_RULE);
    await expect(resolve(https, "unknown.example.com", false)).rejects.toThrow(/ENOTFOUND/u);
  });
});

// The list of hosts called in clear lets no other host through (docs/adr/0034): not another address however it is
// written, not a name that resolves to the listed address.
const listedInClear = { ...STRICT_OUTBOUND_RULE, clearHosts: ["203.0.113.7", "panel.example.com"] };
const clear = { reason: "address-in-clear" };

function resolveInClear(answers: Record<string, string[]>, hostname: string): Promise<unknown> {
  const lookup: LookupFunction = (name, _options, callback) => {
    const found = answers[name];
    if (found === undefined) callback(new Error("ENOTFOUND"), "");
    else callback(null, found[0] ?? "", 4);
  };
  const guarded = guardLookup(lookup, "http:", listedInClear);
  return new Promise((done, fail) => {
    guarded(hostname, {}, (error, address) => {
      if (error === null) done(address);
      else fail(error);
    });
  });
}

describe("the hosts called in clear", () => {
  it("lets through the host listed, whatever its case, port or final dot", () => {
    for (const address of ["http://203.0.113.7", "http://203.0.113.7:8080/x", "http://PANEL.Example.COM:3000"]) {
      expect(outboundAddressRefusal(address, listedInClear), address).toBeUndefined();
    }
  });

  it("refuses in clear any other IP address, however it is written", () => {
    for (const address of [
      "http://203.0.113.8",
      "http://[::ffff:203.0.113.8]",
      "http://3405803784", // 203.0.113.8 as one number
      "http://0xcb.0.113.8",
      "http://203.0.113.7@203.0.113.8/",
      "http://panel.example.com@203.0.113.8/",
      "http://203.0.113.8#@203.0.113.7",
      "http://203.0.113.8\\@203.0.113.7",
      "http://[2001:db8::8]",
    ]) {
      expect(outboundAddressRefusal(address, listedInClear), address).toEqual(clear);
    }
  });

  it("refuses in clear any other name at the connection, even one that resolves to the listed address", async () => {
    const answers = {
      "panel.example.com": ["203.0.113.7"],
      "panel.example.com.": ["203.0.113.7"],
      "other.example.com": ["203.0.113.7"],
      "panel.example.com.evil.test": ["203.0.113.7"],
      "sub.panel.example.com": ["203.0.113.7"],
      "203.0.113.7.nip.io": ["203.0.113.7"],
    };
    await expect(resolveInClear(answers, "panel.example.com")).resolves.toBe("203.0.113.7");
    await expect(resolveInClear(answers, "panel.example.com.")).resolves.toBe("203.0.113.7");
    for (const name of [
      "other.example.com",
      "panel.example.com.evil.test",
      "sub.panel.example.com",
      "203.0.113.7.nip.io",
    ]) {
      await expect(resolveInClear(answers, name), name).rejects.toMatchObject({ refusal: clear });
    }
  });

  it("keeps the https rule, and the special addresses refused, for the host listed", async () => {
    expect(outboundAddressRefusal("https://203.0.113.8", listedInClear)).toBeUndefined();
    const special = { "panel.example.com": ["169.254.169.254"] };
    await expect(resolveInClear(special, "panel.example.com")).rejects.toMatchObject({
      refusal: { reason: "address-refused" },
    });
  });
});
