import type { AddressInfo } from "node:net";

import type { NestExpressApplication } from "@nestjs/platform-express";

import { SILENT_AFTER, UPLOAD_LAG_WARNING_SECONDS } from "@pitrus/core";
import { FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";

import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";

import { hashRecoveryCode, newRecoveryCode } from "./accounts/recovery-codes.js";
import { createApp } from "./app.js";
import type { Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Database } from "./database/database.js";
import { DATABASE } from "./database/database.module.js";
import { accounts, auditLog, recoveryCodes } from "./database/schema.js";
import { FakePasskey } from "./fake-passkey.test-support.js";
import { CONFIRMATION_HEADER } from "./keys/confirmations.js";
import type { Resolver } from "./outbound/outbound-addresses.js";
import { type ProcedurePorts, productionPorts } from "./procedures/ports.js";
import { defaultMonitoringPorts, type MonitoringPorts } from "./monitoring/monitoring.ports.js";
import type { UpdatePorts } from "./update/ports.js";

// A server for the tests of its HTTP behaviour, through a real listening socket, on an empty tool data in memory and a
// clock the tests move. A test file runs startServer before each test and stopServer after: `app`, `base` and `clock`
// are then the current test's. Without vitest, which only tests import (.dependency-cruiser.js).
// Passkeys are answered by a passkey in software (fake-passkey.test-support.ts); the end-to-end tests (apps/web/e2e)
// run them in a browser.

export const ORIGIN = "http://localhost:4399";
export const SETUP_TOKEN = "setup-token-for-the-tests-0123456789abcdef";

export class TestClock implements Clock {
  private time = new Date("2026-12-19T10:00:00.000Z").getTime();
  now(): Date {
    return new Date(this.time);
  }
  advance(milliseconds: number): void {
    this.time += milliseconds;
  }
}

export const config: Config = {
  origin: ORIGIN,
  rpId: "localhost",
  host: "127.0.0.1",
  port: 0,
  databasePath: ":memory:",
  setupToken: SETUP_TOKEN,
  webRoot: "/nonexistent",
  trustProxy: "loopback",
  allowLoopbackAddresses: false,
  clearOutboundHosts: [],
  agentImage: "registry.test/pitrus/agent:1",
  monitorEvery: 0,
  silentAfter: SILENT_AFTER,
  uploadLagWarning: UPLOAD_LAG_WARNING_SECONDS * 1000,
  toolBackupEvery: 0,
  version: "1.2.0",
  updateCheckEvery: 0,
};

/** Resolves no name, without the network: the tests save names under example.test, and literal addresses. */
export const testResolver: Resolver = () => Promise.reject(new Error("getaddrinfo ENOTFOUND"));

/** No newer version, without the network. */
const NO_UPDATES: UpdatePorts = { latest: () => Promise.resolve(undefined), container: "container" };

export let app: NestExpressApplication;
export let base: string;
export let clock: TestClock;

/** Starts a server on an empty tool data, with a new clock. */
export function startServer(): Promise<void> {
  return launch({});
}

/**
 * Starts a server whose monitoring reaches what the test gives in place of the storage and the alert channel, and
 * whose configuration differs from the tests' by what `changes` gives: a tool data in a file, for one.
 */
export function startServerWith(monitoring?: MonitoringPorts, changes: Partial<Config> = {}): Promise<void> {
  return launch({ changes, ...(monitoring === undefined ? {} : { monitoring }) });
}

/**
 * Starts a server whose procedures go through the ports the test gives, and whose monitoring reads the same storage
 * and engine, sending its alerts nowhere; with `databasePath`, on the tool data of that file, as a server restarted
 * finds it.
 */
export function startServerWithPorts(ports: ProcedurePorts, databasePath?: string): Promise<void> {
  const monitoring: MonitoringPorts = {
    storage: (access, rule) => ports.storage(access, rule),
    inspect: (_access, _rule, now) => Promise.resolve({ checkedAt: now }),
    send: () => Promise.resolve(),
    engine: (name) => (name === ports.engine.name ? ports.engine : undefined),
  };
  return launch({ ports, monitoring, ...(databasePath === undefined ? {} : { databasePath }) });
}

/** Starts a server on the ports the test gives, for the trials of the settings: each part of the outside by itself. */
export function startServerWithTrials(options: {
  readonly ports: ProcedurePorts;
  readonly monitoring: MonitoringPorts;
}): Promise<void> {
  return launch(options);
}

/** Starts a server on a fake platform and the versions of Pitrus the test gives, for its updates. */
export function startServerWithUpdates(
  platform: FakePlatform,
  updates: UpdatePorts,
  changes: Partial<Config> = {},
): Promise<void> {
  const { ports, monitoring } = portsWithTrials();
  return launch({ ports: { ...ports, platform: () => platform }, monitoring, updates, changes });
}

/** The ports of production, but for what a setting is tried with before it is saved: it always works, off the network. */
export function portsWithTrials(): { readonly ports: ProcedurePorts; readonly monitoring: MonitoringPorts } {
  const ports = productionPorts();
  const monitoring = defaultMonitoringPorts();
  return {
    ports: {
      ...ports,
      platform: (url, rule, patience) => (patience === "trial" ? new FakePlatform() : ports.platform(url, rule)),
    },
    monitoring: {
      ...monitoring,
      storage: (access, rule, patience) =>
        patience === "trial" ? new MemoryObjectStorage() : monitoring.storage(access, rule),
    },
  };
}

async function launch(options: {
  readonly ports?: ProcedurePorts;
  readonly monitoring?: MonitoringPorts;
  readonly databasePath?: string;
  readonly changes?: Partial<Config>;
  readonly updates?: UpdatePorts;
}): Promise<void> {
  clock = new TestClock();
  const changed = { ...config, ...options.changes };
  const working = portsWithTrials();
  app = await createApp(
    { ...changed, databasePath: options.databasePath ?? changed.databasePath },
    {
      clock,
      logger: false,
      resolver: testResolver,
      ports: options.ports ?? working.ports,
      monitoring: options.monitoring ?? working.monitoring,
      updates: options.updates ?? NO_UPDATES,
    },
  );
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${String((app.getHttpServer().address() as AddressInfo).port)}`;
}

export async function stopServer(): Promise<void> {
  await app.close();
}

export function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  });
}

/** A request with any method, from the interface's origin. */
export function send(
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${path}`, { headers });
}

/** An account with known recovery codes, written straight into the tool data. */
export function seedAccount(name: string): string[] {
  const database = app.get<Database>(DATABASE);
  const id = `account-${name}`;
  database
    .insert(accounts)
    .values({ id, name, role: "administrator", userHandle: `handle-${name}`, createdAt: clock.now().toISOString() })
    .run();
  const codes = Array.from({ length: 3 }, newRecoveryCode);
  database
    .insert(recoveryCodes)
    .values(codes.map((code) => ({ codeHash: hashRecoveryCode(code), accountId: id, createdAt: "" })))
    .run();
  return codes;
}

export function sessionCookie(response: Response): string {
  const header = response.headers.getSetCookie().find((value) => value.startsWith("__Host-pitrus-session="));
  if (header === undefined) {
    throw new Error("The response sets no session cookie.");
  }
  return header.split(";")[0] ?? "";
}

export function auditRows() {
  return app.get<Database>(DATABASE).select().from(auditLog).all();
}

/** The cookies of one browser: kept from each response, sent with each request. */
export class Browser {
  private readonly cookies = new Map<string, string>();

  private keep(response: Response): Response {
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(";")[0] ?? "";
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
    return response;
  }

  /** Another browser with the same cookies: a session cookie copied by a thief. */
  stolen(): Browser {
    const thief = new Browser();
    for (const [name, value] of this.cookies) {
      thief.cookies.set(name, value);
    }
    return thief;
  }

  private get cookie(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async post(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
    return this.keep(await post(path, body, { ...headers, cookie: this.cookie }));
  }

  async get(path: string): Promise<Response> {
    return this.keep(await get(path, { cookie: this.cookie }));
  }

  async put(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
    return this.keep(await send("PUT", path, body, { ...headers, cookie: this.cookie }));
  }

  async delete(path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Response> {
    return this.keep(await send("DELETE", path, body, { ...headers, cookie: this.cookie }));
  }

  async signedIn(): Promise<boolean> {
    return (await this.get("/api/session")).status === 200;
  }

  /** Runs a registration with the passkey: the options, then the answer. */
  async register(
    path: string,
    body: unknown,
    passkey: FakePasskey,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const options = (await (await this.post(`${path}/options`, body)).json()) as PublicKeyCredentialCreationOptionsJSON;
    return this.post(`${path}/verify`, { credential: passkey.register(options) }, headers);
  }

  async signInWithPasskey(passkey: FakePasskey): Promise<Response> {
    const options = (await (await this.post("/api/sign-in/options")).json()) as PublicKeyCredentialRequestOptionsJSON;
    return this.post("/api/sign-in/verify", { credential: passkey.authenticate(options) });
  }
}

export function newPasskey(): FakePasskey {
  return new FakePasskey(ORIGIN, "localhost");
}

/** The first account, created in `browser` with `passkey`; its recovery codes. */
export async function setUp(browser: Browser, passkey: FakePasskey): Promise<string[]> {
  const response = await browser.register("/api/setup", { setupToken: SETUP_TOKEN, name: "Ada" }, passkey);
  if (response.status !== 200) {
    throw new Error(`Creating the first account answered ${String(response.status)}.`);
  }
  const { confirmation } = (await response.json()) as { confirmation: string };
  return recoveryCodesOf(browser, confirmation);
}

/** Makes the recovery codes of the account signed in, as the first visit does for its rescue file. */
export async function recoveryCodesOf(browser: Browser, confirmation: string): Promise<string[]> {
  const response = await browser.post("/api/account/recovery-codes", {}, { [CONFIRMATION_HEADER]: confirmation });
  if (response.status !== 200) {
    throw new Error(`Making the recovery codes answered ${String(response.status)}.`);
  }
  return ((await response.json()) as { recoveryCodes: string[] }).recoveryCodes;
}
