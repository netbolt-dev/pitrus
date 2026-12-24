import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiFailure, request } from "../api.js";
import {
  closeInVault,
  forgetVault,
  openVault,
  prepareBrowser,
  proofMessage,
  setBound,
  useVaultStore,
  vaultState,
} from "./browser-vault.js";
import { MemoryStore } from "./browser-vault.test-support.js";
import { fromBase64url, randomBytes, toBase64url, utf8 } from "./encoding.js";

const ACCOUNT = { installationId: "installation-one", accountId: "account-ada" };
/** Stands for an account key: the vault does not read it. */
const KEY = "the account key of Ada";
const half = () => toBase64url(randomBytes(32));

let store: MemoryStore;

beforeEach(() => {
  store = new MemoryStore();
  useVaultStore(store);
  setBound(false);
});

async function rememberingBrowser(serverHalf: string): Promise<string> {
  const browser = await prepareBrowser();
  if (browser === undefined) throw new Error("This browser keeps nothing.");
  await browser.adopt();
  await closeInVault(KEY, serverHalf, ACCOUNT);
  return browser.publicKey;
}

describe("the vault of a browser", () => {
  it("opens with the half of the server, for the account and the installation it was closed for", async () => {
    const serverHalf = half();
    await rememberingBrowser(serverHalf);
    expect(await vaultState()).toMatchObject({ holdsKey: true });
    expect(await openVault(serverHalf, ACCOUNT)).toBe(KEY);
    expect(await openVault(half(), ACCOUNT)).toBeUndefined();
    expect(await openVault(serverHalf, { ...ACCOUNT, accountId: "account-grace" })).toBeUndefined();
    expect(await openVault(serverHalf, { ...ACCOUNT, installationId: "installation-two" })).toBeUndefined();
  });

  it("keeps two keys no script can export, and the account key encrypted only", async () => {
    await rememberingBrowser(half());
    const record = store.records.get("current");
    if (record?.closed === undefined) throw new Error("Nothing was stored.");
    for (const key of [record.deviceKey, record.signingKey]) {
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey(key.type === "secret" ? "raw" : "pkcs8", key)).rejects.toThrow();
    }
    expect(new TextDecoder().decode(record.closed.ciphertext)).not.toContain("account key");
  });

  it("does not open once the record is copied next to other keys of a browser", async () => {
    const serverHalf = half();
    await rememberingBrowser(serverHalf);
    const stolen = store.records.get("current")?.closed;
    store = new MemoryStore();
    useVaultStore(store);
    await rememberingBrowser(serverHalf);
    const mine = store.records.get("current");
    if (mine === undefined || stolen === undefined) throw new Error("Nothing was stored.");
    store.records.set("current", { ...mine, closed: stolen });
    expect(await openVault(serverHalf, ACCOUNT)).toBeUndefined();
  });

  it("is forgotten, but not when another tab has just replaced it", async () => {
    const first = await rememberingBrowser(half());
    const second = await rememberingBrowser(half());
    await forgetVault(first);
    expect(await vaultState()).toEqual({ publicKey: second, holdsKey: true });
    await forgetVault(second);
    expect(await vaultState()).toBeUndefined();
  });

  it("does without a browser that stores nothing", async () => {
    store.refuses = true;
    expect(await prepareBrowser()).toBeUndefined();
    expect(await vaultState()).toBeUndefined();
  });
});

describe("the requests of a browser that remembers the keys", () => {
  const calls: { method: string; path: string; body: string; headers: Record<string, string> }[] = [];
  let refusals = 0;

  beforeEach(() => {
    calls.length = 0;
    refusals = 0;
    vi.stubGlobal("fetch", (path: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
      const { method, body = "", headers } = init;
      calls.push({ method, path, body, headers });
      if (path === "/api/session/challenge") {
        return Promise.resolve(Response.json({ challenge: `challenge-${String(calls.length)}` }));
      }
      if (refusals > 0) {
        refusals -= 1;
        return Promise.resolve(Response.json({ code: "browser_proof_required" }, { status: 403 }));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("carry a signature of the method, the path with its query, and the body", async () => {
    const publicKey = await rememberingBrowser(half());
    await request("POST", "/api/restores?a=1", { databaseId: "orders" });
    const sent = calls.at(-1);
    const [challenge = "", signature = ""] = (sent?.headers["pitrus-browser-proof"] ?? "").split(".");
    expect(challenge).toBe("challenge-1");
    // What the server rebuilds, line by line (security/browser-proof.ts).
    const body = bytesToHex(sha256(utf8('{"databaseId":"orders"}')));
    const message = new TextEncoder().encode(
      ["pitrus browser proof v1", challenge, "POST", "/api/restores?a=1", body].join("\n"),
    );
    const key = await crypto.subtle.importKey(
      "raw",
      fromBase64url(publicKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const algorithm = { name: "ECDSA", hash: "SHA-256" };
    expect(await crypto.subtle.verify(algorithm, key, fromBase64url(signature), message)).toBe(true);
    expect(
      await proofMessage({ challenge, method: "POST", path: "/api/restores?a=1", body: sent?.body ?? "" }),
    ).toEqual(message);
  });

  it("read, sign in, sign out and answer a passkey without one", async () => {
    await rememberingBrowser(half());
    await request("GET", "/api/settings");
    for (const path of ["/api/sign-in/verify", "/api/sign-out", "/api/keys/unlock/verify", "/api/keys/confirm"]) {
      await request("POST", path, {});
    }
    expect(calls).toHaveLength(5);
    expect(calls.some(({ headers }) => "pitrus-browser-proof" in headers)).toBe(false);
  });

  it("are not signed in a session bound to no browser", async () => {
    await request("POST", "/api/restores", {});
    expect(calls).toHaveLength(1);
  });

  it("are signed once refused, when another tab bound the session meanwhile", async () => {
    await rememberingBrowser(half());
    setBound(false);
    refusals = 1;
    await request("POST", "/api/restores", {});
    expect(calls.map(({ path }) => path)).toEqual(["/api/restores", "/api/session/challenge", "/api/restores"]);
    expect(calls.at(-1)?.headers["pitrus-browser-proof"]).toMatch(/^challenge-2\./u);
  });

  it("are tried once more, no longer: a browser the server does not know is told so", async () => {
    await rememberingBrowser(half());
    refusals = 5;
    await expect(request("POST", "/api/restores", {})).rejects.toEqual(new ApiFailure("browser_proof_required"));
    expect(calls.filter(({ path }) => path === "/api/restores")).toHaveLength(2);
  });
});
