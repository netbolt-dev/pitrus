import { describe, expect, it } from "vitest";

import { ConfigError, readConfig, UPDATE_CHECK_EVERY } from "./config.js";

const TOKEN = "a".repeat(44);

describe("readConfig", () => {
  it("accepts a domain over HTTPS, and takes its host as the relying party", () => {
    const config = readConfig({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_SETUP_TOKEN: TOKEN });
    expect(config.origin).toBe("https://pitrus.example.com");
    expect(config.rpId).toBe("pitrus.example.com");
    expect(config.port).toBe(3000);
    expect(config.setupToken).toBe(TOKEN);
  });

  it("shares the lock of the creations only when a development tool gives its folder", () => {
    expect(readConfig({ PITRUS_ORIGIN: "http://localhost:4300" }).creationLock).toBeUndefined();
    expect(
      readConfig({ PITRUS_ORIGIN: "http://localhost:4300", PITRUS_DOKPLOY_CREATION_LOCK: " " }).creationLock,
    ).toBeUndefined();
    expect(
      readConfig({ PITRUS_ORIGIN: "http://localhost:4300", PITRUS_DOKPLOY_CREATION_LOCK: "/tmp/pitrus-locks" })
        .creationLock,
    ).toBe("/tmp/pitrus-locks");
  });

  it("accepts localhost over HTTP", () => {
    expect(readConfig({ PITRUS_ORIGIN: "http://localhost:4300" }).rpId).toBe("localhost");
    expect(readConfig({ PITRUS_ORIGIN: "http://pitrus.localhost" }).rpId).toBe("pitrus.localhost");
  });

  it("refuses another host over HTTP, and says why", () => {
    expect(() => readConfig({ PITRUS_ORIGIN: "http://pitrus.example.com" })).toThrow(ConfigError);
    expect(() => readConfig({ PITRUS_ORIGIN: "http://pitrus.example.com" })).toThrow(/only over HTTPS/u);
    expect(() => readConfig({ PITRUS_ORIGIN: "http://pitrus.203.0.113.5.sslip.io" })).toThrow(/only over HTTPS/u);
  });

  it("refuses an IP address, even over HTTPS", () => {
    expect(() => readConfig({ PITRUS_ORIGIN: "https://203.0.113.5" })).toThrow(/need a domain name/u);
    expect(() => readConfig({ PITRUS_ORIGIN: "http://127.0.0.1:3000" })).toThrow(/need a domain name/u);
    expect(() => readConfig({ PITRUS_ORIGIN: "https://[2001:db8::1]" })).toThrow(/need a domain name/u);
  });

  it("refuses a missing origin, a path, or another scheme", () => {
    expect(() => readConfig({})).toThrow(/PITRUS_ORIGIN is not set/u);
    expect(() => readConfig({ PITRUS_ORIGIN: "https://example.com/pitrus" })).toThrow(/without a path/u);
    expect(() => readConfig({ PITRUS_ORIGIN: "ftp://example.com" })).toThrow(/https:/u);
  });

  it("takes a relying party that the host belongs to, and no other", () => {
    expect(readConfig({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_RP_ID: "example.com" }).rpId).toBe(
      "example.com",
    );
    expect(() => readConfig({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_RP_ID: "other.com" })).toThrow(
      ConfigError,
    );
  });

  it("calls loopback addresses only when told to, for development", () => {
    const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(readConfig(origin).allowLoopbackAddresses).toBe(false);
    expect(readConfig({ ...origin, PITRUS_ALLOW_LOOPBACK_ADDRESSES: "true" }).allowLoopbackAddresses).toBe(true);
    expect(readConfig({ ...origin, PITRUS_ALLOW_LOOPBACK_ADDRESSES: "false" }).allowLoopbackAddresses).toBe(false);
    expect(() => readConfig({ ...origin, PITRUS_ALLOW_LOOPBACK_ADDRESSES: "yes" })).toThrow(/true or false/u);
  });

  it("calls no public host in clear unless told to, and then only the hosts listed", () => {
    const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(readConfig(origin).clearOutboundHosts).toEqual([]);
    expect(
      readConfig({ ...origin, PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS: " 203.0.113.7, Panel.Example.com ,," })
        .clearOutboundHosts,
    ).toEqual(["203.0.113.7", "panel.example.com"]);
    for (const wrong of ["http://203.0.113.7", "203.0.113.7:3000", "*.example.com", "panel.example.com/path"]) {
      expect(() => readConfig({ ...origin, PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS: wrong })).toThrow(ConfigError);
    }
    // A name's final dot and an IPv6 address's brackets go, as the rule compares hosts.
    expect(
      readConfig({ ...origin, PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS: "PANEL.Example.com.,[2001:DB8::7]" })
        .clearOutboundHosts,
    ).toEqual(["panel.example.com", "2001:db8::7"]);
  });

  it("stops at an entry that would name another host, a port, a path or a user", () => {
    for (const wrong of [
      "user@panel.example.com",
      "evil.test@panel.example.com",
      "panel.example.com@evil.test",
      "evil.test\\panel.example.com",
      "evil.test/panel.example.com",
      "evil.test#panel.example.com",
      "evil.test?panel.example.com",
      "panel.example.com:80",
      "3405803783",
      "0xcb.0.113.7",
      "*",
      "https://panel.example.com",
      "panel example com",
    ]) {
      expect(
        () => readConfig({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS: wrong }),
        wrong,
      ).toThrow(ConfigError);
    }
  });

  it("reads the agents' image with its tag, and installs none without it", () => {
    const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(readConfig(origin).agentImage).toBeUndefined();
    expect(readConfig({ ...origin, PITRUS_AGENT_IMAGE: "registry.example.com/pitrus/agent:1.0.0" }).agentImage).toBe(
      "registry.example.com/pitrus/agent:1.0.0",
    );
    expect(() => readConfig({ ...origin, PITRUS_AGENT_IMAGE: "agent" })).toThrow(/with its tag/u);
    expect(() => readConfig({ ...origin, PITRUS_AGENT_IMAGE: "agent:1; rm" })).toThrow(/with its tag/u);
  });

  it("reads the version its image carries, and keeps starting as a build from sources without one", () => {
    const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(readConfig({ ...origin, PITRUS_VERSION: "1.3.0" }).version).toBe("1.3.0");
    expect(readConfig({ ...origin, PITRUS_VERSION: "v1.3.0" }).version).toBe("1.3.0");
    for (const other of [undefined, "", "unknown", "1.3", "1.3.0-rc.1"]) {
      expect(readConfig({ ...origin, PITRUS_VERSION: other }).version, other).toBeUndefined();
    }
  });

  it("looks for a newer version, unless told not to", () => {
    const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(readConfig(origin).updateCheckEvery).toBe(UPDATE_CHECK_EVERY);
    expect(readConfig({ ...origin, PITRUS_CHECK_UPDATES: "true" }).updateCheckEvery).toBe(UPDATE_CHECK_EVERY);
    expect(readConfig({ ...origin, PITRUS_CHECK_UPDATES: "false" }).updateCheckEvery).toBe(0);
    expect(() => readConfig({ ...origin, PITRUS_CHECK_UPDATES: "no" })).toThrow(/must be true or false/u);
  });

  it("refuses a short setup token without showing it", () => {
    const short = "short-token-value";
    let message = "";
    try {
      readConfig({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_SETUP_TOKEN: short });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/too short/u);
    expect(message).not.toContain(short);
  });

  it("reads the delays of the monitoring, production's unless set, and refuses one out of its bounds", () => {
    const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(readConfig(origin)).toMatchObject({ monitorEvery: 60_000, silentAfter: 900_000, uploadLagWarning: 900_000 });
    expect(
      readConfig({
        ...origin,
        PITRUS_DELAY_MONITOR_ROUND: "15s",
        PITRUS_DELAY_AGENT_SILENT: "2m",
        PITRUS_DELAY_UPLOAD_LAG: "2m",
      }),
    ).toMatchObject({ monitorEvery: 15_000, silentAfter: 120_000, uploadLagWarning: 120_000 });
    expect(() => readConfig({ ...origin, PITRUS_DELAY_AGENT_SILENT: "30s" })).toThrow(
      "PITRUS_DELAY_AGENT_SILENT is a duration from 2m to 1h, such as 15m.",
    );
  });
});

describe("the proxies the server trusts", () => {
  const origin = { PITRUS_ORIGIN: "https://pitrus.example.com" };

  it("are the loopback only unless set, and the platform's proxy by its name in the template", () => {
    expect(readConfig(origin).trustProxy).toBe("loopback");
    expect(readConfig({ ...origin, PITRUS_TRUST_PROXY: "dokploy-traefik" }).trustProxy).toBe("dokploy-traefik");
  });

  it("refuse a setting that names no address, subnet, word or host", () => {
    let error: unknown;
    try {
      readConfig({ ...origin, PITRUS_TRUST_PROXY: "10.0.0.0/40" });
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).setting).toBe("PITRUS_TRUST_PROXY");
  });
});

describe("why a setting keeps the server from starting", () => {
  /** The problem and the setting of the error that the environment raises. */
  function problemOf(env: Record<string, string>): [string, string | undefined] {
    try {
      readConfig(env);
    } catch (error) {
      if (error instanceof ConfigError) return [error.problem, error.setting];
      throw error;
    }
    return ["none", undefined];
  }

  it("tells the origin's problems apart, and names every other setting", () => {
    expect(problemOf({})).toEqual(["origin_missing", "PITRUS_ORIGIN"]);
    expect(problemOf({ PITRUS_ORIGIN: "pitrus" })).toEqual(["origin_invalid", "PITRUS_ORIGIN"]);
    expect(problemOf({ PITRUS_ORIGIN: "https://example.com/pitrus" })).toEqual(["origin_invalid", "PITRUS_ORIGIN"]);
    expect(problemOf({ PITRUS_ORIGIN: "ftp://example.com" })).toEqual(["origin_invalid", "PITRUS_ORIGIN"]);
    expect(problemOf({ PITRUS_ORIGIN: "https://203.0.113.5" })).toEqual(["origin_ip", "PITRUS_ORIGIN"]);
    expect(problemOf({ PITRUS_ORIGIN: "http://pitrus-0a1b2c-203-0-113-5.sslip.io" })).toEqual([
      "origin_http",
      "PITRUS_ORIGIN",
    ]);
    const https = { PITRUS_ORIGIN: "https://pitrus.example.com" };
    expect(problemOf({ ...https, PITRUS_RP_ID: "other.com" })).toEqual(["invalid", "PITRUS_RP_ID"]);
    expect(problemOf({ ...https, PITRUS_PORT: "70000" })).toEqual(["invalid", "PITRUS_PORT"]);
    expect(problemOf({ ...https, PITRUS_SETUP_TOKEN: "short" })).toEqual(["invalid", "PITRUS_SETUP_TOKEN"]);
    expect(problemOf({ ...https, PITRUS_ALLOW_LOOPBACK_ADDRESSES: "yes" })).toEqual([
      "invalid",
      "PITRUS_ALLOW_LOOPBACK_ADDRESSES",
    ]);
    expect(problemOf({ ...https, PITRUS_AGENT_IMAGE: "agent" })).toEqual(["invalid", "PITRUS_AGENT_IMAGE"]);
  });
});
