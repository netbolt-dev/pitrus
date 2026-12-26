import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ConfigError, readConfig, readListening } from "./config.js";
import { refusalApp, refusalOf } from "./refusal.js";

const TOKEN = "a".repeat(44);

/** The refusal of an environment the server cannot start with. */
function refusalFor(env: Record<string, string>) {
  try {
    readConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return refusalOf(error, env);
    throw error;
  }
  throw new Error("The settings were accepted.");
}

describe("refusalOf", () => {
  it("names the origin over HTTP that the domain of a template is, and repeats it", () => {
    expect(
      refusalFor({ PITRUS_ORIGIN: "http://pitrus-0a1b2c-203-0-113-5.sslip.io", PITRUS_SETUP_TOKEN: TOKEN }),
    ).toEqual({
      problem: "origin_http",
      setting: "PITRUS_ORIGIN",
      origin: "http://pitrus-0a1b2c-203-0-113-5.sslip.io",
    });
    expect(refusalFor({ PITRUS_ORIGIN: "https://203.0.113.5" })).toEqual({
      problem: "origin_ip",
      setting: "PITRUS_ORIGIN",
      origin: "https://203.0.113.5",
    });
    expect(refusalFor({})).toEqual({ problem: "origin_missing", setting: "PITRUS_ORIGIN" });
  });

  it("never repeats an origin with credentials, a path, a query or a fragment, nor one that is no address", () => {
    for (const origin of [
      "https://admin:password-of-the-proxy@pitrus.example.com",
      "http://admin:password-of-the-proxy@pitrus.example.com",
      "https://pitrus.example.com/?token=token-of-the-query",
      "http://pitrus.example.com/path-of-a-secret",
      "https://pitrus.example.com/#fragment-of-a-secret",
      "not an address, secret-of-the-value",
    ]) {
      const refusal = refusalFor({ PITRUS_ORIGIN: origin, PITRUS_SETUP_TOKEN: TOKEN });
      expect(refusal, origin).toEqual({ problem: "origin_invalid", setting: "PITRUS_ORIGIN" });
      expect(JSON.stringify(refusal), origin).not.toMatch(/password|token-of|secret/u);
    }
  });

  it("repeats only the scheme, host and port of an origin, whatever error it comes with", () => {
    const env = { PITRUS_ORIGIN: "http://admin:password-of-the-proxy@Pitrus.Example.com:80/?token=token-of-the-query" };
    expect(refusalOf(new ConfigError("Over HTTP.", "origin_http", "PITRUS_ORIGIN"), env)).toEqual({
      problem: "origin_http",
      setting: "PITRUS_ORIGIN",
      origin: "http://pitrus.example.com",
    });
    expect(refusalOf(new ConfigError("Not an origin.", "origin_invalid", "PITRUS_ORIGIN"), env)).toEqual({
      problem: "origin_invalid",
      setting: "PITRUS_ORIGIN",
    });
  });

  it("names another setting without its value, which may be a secret", () => {
    const refusal = refusalFor({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_SETUP_TOKEN: "short-secret" });
    expect(refusal).toEqual({ problem: "invalid", setting: "PITRUS_SETUP_TOKEN" });
    expect(JSON.stringify(refusal)).not.toContain("short-secret");
    expect(refusalFor({ PITRUS_ORIGIN: "https://pitrus.example.com", PITRUS_TRUST_PROXY: "http://proxy" })).toEqual({
      problem: "invalid",
      setting: "PITRUS_TRUST_PROXY",
    });
  });
});

describe("readListening", () => {
  it("listens where the settings say, or on the defaults when they cannot be read", () => {
    expect(readListening({ PITRUS_HOST: "127.0.0.1", PITRUS_PORT: "4100" })).toEqual({ host: "127.0.0.1", port: 4100 });
    expect(readListening({ PITRUS_PORT: "not a port" })).toEqual({ host: "0.0.0.0", port: 3000 });
  });
});

describe("a server that refused to start", () => {
  let server: Server | undefined;
  let webRoot: string | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (server === undefined) resolve();
      else
        server.close(() => {
          resolve();
        });
    });
    if (webRoot !== undefined) await rm(webRoot, { recursive: true, force: true });
  });

  async function start(): Promise<string> {
    webRoot = await mkdtemp(join(tmpdir(), "pitrus-refusal-"));
    await writeFile(join(webRoot, "index.html"), "<!doctype html><title>Pitrus</title>");
    const app = refusalApp({ problem: "origin_http", setting: "PITRUS_ORIGIN", origin: "http://a.example" }, webRoot);
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => {
        resolve(listening);
      });
    });
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  it("says why in its status, and answers nothing else of the API", async () => {
    const base = await start();
    const status = await fetch(`${base}/api/status`);
    expect(await status.json()).toEqual({
      setupRequired: false,
      setupTokenConfigured: false,
      platform: "Dokploy",
      refused: { problem: "origin_http", setting: "PITRUS_ORIGIN", origin: "http://a.example" },
    });
    for (const [method, path] of [
      ["GET", "/api/session"],
      ["POST", "/api/setup/options"],
    ] as const) {
      const response = await fetch(`${base}${path}`, { method });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ code: "server_refused_to_start" });
    }
  });

  it("serves the web interface with the headers of a running server", async () => {
    const base = await start();
    const page = await fetch(`${base}/databases`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Pitrus</title>");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(page.headers.get("x-powered-by")).toBeNull();
  });
});
