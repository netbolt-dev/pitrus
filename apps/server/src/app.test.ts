import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { INVITATION_LIFETIME } from "./accounts/accounts.service.js";
import { CEREMONY_LIFETIME } from "./accounts/ceremonies.service.js";
import { code, confirmed } from "./keys/keys.test-support.js";
import { SESSION_IDLE_TIMEOUT, SESSION_LIFETIME } from "./security/sessions.service.js";
import {
  auditRows,
  base,
  Browser,
  clock,
  get,
  newPasskey,
  post,
  seedAccount,
  sessionCookie,
  SETUP_TOKEN,
  setUp,
  startServer,
  stopServer,
} from "./server.test-support.js";

// The HTTP behaviour of the server, through a real listening socket: headers, cookies, origin checks, throttling,
// sessions and the audit log.

beforeEach(startServer);
afterEach(stopServer);

describe("the server", () => {
  it("sends security headers: a content security policy without inline scripts, no framing, no referrer", async () => {
    const response = await get("/api/status");
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("asks for the first account until one exists", async () => {
    expect(await (await get("/api/status")).json()).toEqual({
      setupRequired: true,
      setupTokenConfigured: true,
      platform: "Dokploy",
    });
    seedAccount("ada");
    expect(await (await get("/api/status")).json()).toEqual({
      setupRequired: false,
      setupTokenConfigured: true,
      platform: "Dokploy",
    });
  });

  it("refuses a change from another origin, or without one", async () => {
    const other = await post("/api/sign-in/recovery-code", { codes: ["x"] }, { origin: "https://evil.example" });
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ code: "forbidden_origin" });
    const crossSite = await post("/api/sign-in/recovery-code", { codes: ["x"] }, { "sec-fetch-site": "cross-site" });
    expect(crossSite.status).toBe(403);
    const none = await fetch(`${base}/api/sign-in/recovery-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(none.status).toBe(403);
  });

  it("refuses a wrong setup token, and records the attempt without the token", async () => {
    const wrong = "wrong-setup-token-0123456789abcdefghijkl";
    const response = await post("/api/setup/options", { setupToken: wrong, name: "Ada" });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "invalid_setup_token" });
    const rows = auditRows();
    expect(rows.map((row) => row.action)).toEqual(["setup_refused"]);
    expect(JSON.stringify(rows)).not.toContain(wrong);
  });

  it("starts the first account's passkey ceremony with the right setup token", async () => {
    const response = await post("/api/setup/options", { setupToken: SETUP_TOKEN, name: "Ada" });
    expect(response.status).toBe(200);
    const options = (await response.json()) as { rp: { id: string }; authenticatorSelection: unknown };
    expect(options.rp.id).toBe("localhost");
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    const ceremony = response.headers.getSetCookie().find((value) => value.startsWith("__Host-pitrus-ceremony="));
    expect(ceremony).toMatch(/HttpOnly/u);
    expect(ceremony).toMatch(/Secure/u);
    expect(ceremony).toMatch(/SameSite=Strict/u);
  });

  it("refuses the setup token once an account exists", async () => {
    seedAccount("ada");
    const response = await post("/api/setup/options", { setupToken: SETUP_TOKEN, name: "Eve" });
    expect(response.status).toBe(409);
  });

  it("signs in with a recovery code once, with a Secure, HttpOnly, SameSite=Strict session cookie", async () => {
    const [code = ""] = seedAccount("ada");
    const response = await post("/api/sign-in/recovery-code", { codes: [code.toLowerCase()] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ account: { id: "account-ada", name: "ada" } });
    const header = response.headers.getSetCookie().find((value) => value.startsWith("__Host-pitrus-session=")) ?? "";
    expect(header).toMatch(/; Path=\//u);
    expect(header).toMatch(/; HttpOnly/u);
    expect(header).toMatch(/; Secure/u);
    expect(header).toMatch(/; SameSite=Strict/u);
    const cookie = sessionCookie(response);
    const session = await get("/api/session", { cookie });
    expect(await session.json()).toEqual({ account: { id: "account-ada", name: "ada" }, method: "recovery_code" });

    const again = await post("/api/sign-in/recovery-code", { codes: [code] });
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ code: "invalid_recovery_code" });
  });

  it("signs out, after which the session is gone", async () => {
    const [code = ""] = seedAccount("ada");
    const cookie = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [code] }));
    const signOut = await post("/api/sign-out", {}, { cookie });
    expect(signOut.status).toBe(204);
    expect(signOut.headers.getSetCookie().join()).toMatch(/__Host-pitrus-session=;/u);
    expect((await get("/api/session", { cookie })).status).toBe(401);
    expect((await get("/api/audit-log", { cookie })).status).toBe(401);
  });

  it("ends a session after two hours without a request", async () => {
    const [code = ""] = seedAccount("ada");
    const cookie = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [code] }));
    clock.advance(SESSION_IDLE_TIMEOUT - 60_000);
    expect((await get("/api/session", { cookie })).status).toBe(200);
    clock.advance(SESSION_IDLE_TIMEOUT - 60_000);
    expect((await get("/api/session", { cookie })).status).toBe(200);
    clock.advance(SESSION_IDLE_TIMEOUT);
    const ended = await get("/api/session", { cookie });
    expect(ended.status).toBe(401);
    // The cookie of a session that ended says so once, and is cleared: the sign-in page tells the person why.
    expect(await ended.json()).toEqual({ code: "session_ended" });
    expect(ended.headers.get("set-cookie")).toMatch(/__Host-pitrus-session=;/u);
  });

  it("keeps the routes of an account behind a session", async () => {
    for (const path of ["/api/session", "/api/account", "/api/accounts", "/api/audit-log"]) {
      const response = await get(path);
      expect(response.status, path).toBe(401);
      expect(await response.json()).toEqual({ code: "not_signed_in" });
    }
    expect((await post("/api/invitations", {})).status).toBe(401);
  });

  it("records sign-ins, failures and sign-outs in the audit log, without any secret", async () => {
    const codes = seedAccount("ada");
    const [first = "", second = ""] = codes;
    await post("/api/sign-in/recovery-code", { codes: ["AAAA-BBBB-CCCC-DDDD"] });
    const cookie = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [first] }));
    // A session alone invites no one: it takes a confirmation by a passkey, which this account has not.
    const invitation = await post("/api/invitations", {}, { cookie });
    expect(invitation.status).toBe(403);
    expect(await invitation.json()).toEqual({ code: "confirmation_required" });
    await post("/api/sign-out", {}, { cookie });
    const cookie2 = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [second] }));

    const page = (await (await get("/api/audit-log", { cookie: cookie2 })).json()) as {
      entries: { action: string; account: { name: string } | null; details: unknown }[];
      next: number | null;
    };
    expect(page.entries.map((entry) => entry.action)).toEqual([
      "signed_in",
      "signed_out",
      "signed_in",
      "sign_in_failed",
    ]);
    expect(page.entries[0]).toMatchObject({ account: { name: "ada" }, details: { method: "recovery_code" } });
    expect(page.entries[3]).toMatchObject({ account: null, details: { method: "recovery_code" } });
    expect(page.next).toBeNull();

    const stored = JSON.stringify(auditRows());
    for (const secret of [...codes, cookie.split("=")[1] ?? "", cookie2.split("=")[1] ?? ""]) {
      expect(stored).not.toContain(secret);
    }
  });

  it("filters the audit log by person, nobody signed in included, and by kind of action, and names its people", async () => {
    const [ada = ""] = seedAccount("ada");
    const [bob = ""] = seedAccount("bob");
    await post("/api/sign-in/recovery-code", { codes: ["AAAA-BBBB-CCCC-DDDD"] });
    const adaCookie = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [ada] }));
    const bobCookie = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [bob] }));
    await post("/api/sign-out", {}, { cookie: bobCookie });
    interface Page {
      entries: { action: string; account: { id: string } | null }[];
      people: { accounts: { id: string; name: string }[]; nobody: boolean };
    }
    const read = async (query: string) =>
      (await (await get(`/api/audit-log${query}`, { cookie: adaCookie })).json()) as Page;

    const bobs = await read("?account=account-bob");
    expect(bobs.entries.map((entry) => entry.action)).toEqual(["signed_out", "signed_in"]);
    expect((await read("?account=none")).entries.map((entry) => entry.action)).toEqual(["sign_in_failed"]);
    expect((await read("?account=account-ada&kind=sign-ins")).entries.map((entry) => entry.action)).toEqual([
      "signed_in",
    ]);
    expect((await read("?kind=accounts")).entries).toEqual([]);
    expect(bobs.people).toEqual({
      accounts: [
        { id: "account-ada", name: "ada" },
        { id: "account-bob", name: "bob" },
      ],
      nobody: true,
    });
    expect((await get("/api/audit-log?kind=everything", { cookie: adaCookie })).status).toBe(400);
  });

  it("refuses an unknown invitation", async () => {
    const response = await post("/api/invitations/options", { token: "no-such-invitation", name: "Eve" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "invalid_invitation" });
  });

  it("says on arrival whether an invitation link still opens", async () => {
    const unknown = await post("/api/invitations/check", { token: "no-such-invitation" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ code: "invalid_invitation" });
    expect((await post("/api/invitations/check", {})).status).toBe(400);
  });

  it("limits the checks of an invitation link to ten a minute from one address", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 12; attempt++) {
      statuses.push((await post("/api/invitations/check", { token: `guess-${String(attempt)}` })).status);
    }
    expect(statuses.slice(0, 10).every((status) => status === 404)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it("limits the attempts at a secret to ten a minute from one address", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 12; attempt++) {
      statuses.push((await post("/api/sign-in/recovery-code", { codes: ["AAAA-BBBB-CCCC-DDDD"] })).status);
    }
    expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it("refuses a request whose body does not match", async () => {
    const response = await post("/api/setup/options", { setupToken: SETUP_TOKEN, name: "" });
    expect(response.status).toBe(400);
    // The field refused is named, never its value.
    expect(await response.json()).toEqual({ code: "invalid_request", field: "name" });
  });

  it("creates the first account with a passkey, then signs in with it", async () => {
    const passkey = newPasskey();
    const ada = new Browser();
    expect(await setUp(ada, passkey)).toHaveLength(10);
    expect(await ada.signedIn()).toBe(true);
    expect((await ada.post("/api/sign-out")).status).toBe(204);
    expect((await ada.signInWithPasskey(passkey)).status).toBe(200);
    expect(await ada.signedIn()).toBe(true);
  });

  it("refuses a passkey whose ID is registered already, without failing", async () => {
    const passkey = newPasskey();
    const ada = new Browser();
    await setUp(ada, passkey);

    const again = await ada.register(
      "/api/account/passkeys",
      {},
      passkey.withSameId(),
      await confirmed({ browser: ada, passkey, id: "" }),
    );
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ code: "passkey_refused" });

    const { token } = (await (
      await ada.post("/api/invitations", {}, await confirmed({ browser: ada, passkey, id: "" }))
    ).json()) as { token: string };
    const guest = new Browser();
    const stolen = await guest.register("/api/invitations", { token, name: "Eve" }, passkey.withSameId());
    expect(stolen.status).toBe(400);
    expect(await stolen.json()).toEqual({ code: "passkey_refused" });
    // Nothing of the refused account is kept, and the invitation still works.
    expect(await guest.signedIn()).toBe(false);
    expect((await guest.register("/api/invitations", { token, name: "Grace" }, newPasskey())).status).toBe(200);
    expect(((await (await ada.get("/api/accounts")).json()) as { accounts: unknown[] }).accounts).toHaveLength(2);
  });

  it("closes the other sessions of an account signed in with a recovery code", async () => {
    const laptop = new Browser();
    const [code = ""] = await setUp(laptop, newPasskey());
    const phone = new Browser();
    expect((await phone.post("/api/sign-in/recovery-code", { codes: [code] })).status).toBe(200);
    expect(await phone.signedIn()).toBe(true);
    expect(await laptop.signedIn()).toBe(false);
  });

  it("closes the other sessions when a passkey is added, and keeps the current one", async () => {
    const passkey = newPasskey();
    const laptop = new Browser();
    await setUp(laptop, passkey);
    const phone = new Browser();
    await phone.signInWithPasskey(passkey);
    expect(await phone.signedIn()).toBe(true);

    const confirmation = await confirmed({ browser: laptop, passkey, id: "" });
    expect((await laptop.register("/api/account/passkeys", {}, newPasskey(), confirmation)).status).toBe(204);
    expect(await laptop.signedIn()).toBe(true);
    expect(await phone.signedIn()).toBe(false);
  });

  it("closes the other sessions when the recovery codes are replaced, and keeps the current one", async () => {
    const passkey = newPasskey();
    const laptop = new Browser();
    const [old = ""] = await setUp(laptop, passkey);
    const phone = new Browser();
    await phone.signInWithPasskey(passkey);

    // A session alone does not: a stolen cookie would get codes that sign in, and add a passkey.
    expect(await code(await phone.post("/api/account/recovery-codes"))).toBe("confirmation_required");
    expect(
      (await phone.post("/api/account/recovery-codes", {}, await confirmed({ browser: phone, passkey, id: "" })))
        .status,
    ).toBe(200);
    expect(await phone.signedIn()).toBe(true);
    expect(await laptop.signedIn()).toBe(false);
    expect((await laptop.post("/api/sign-in/recovery-code", { codes: [old] })).status).toBe(401);
  });

  it("ends a session after twelve hours, however active", async () => {
    const [code = ""] = seedAccount("ada");
    const cookie = sessionCookie(await post("/api/sign-in/recovery-code", { codes: [code] }));
    const step = SESSION_IDLE_TIMEOUT - 60_000;
    let elapsed = 0;
    while (elapsed + step < SESSION_LIFETIME) {
      clock.advance(step);
      elapsed += step;
      expect((await get("/api/session", { cookie })).status, `after ${String(elapsed)} ms`).toBe(200);
    }
    clock.advance(step);
    expect((await get("/api/session", { cookie })).status).toBe(401);
  });

  it("forgets a passkey ceremony after five minutes", async () => {
    const ada = new Browser();
    const response = await ada.post("/api/setup/options", { setupToken: SETUP_TOKEN, name: "Ada" });
    const options = (await response.json()) as PublicKeyCredentialCreationOptionsJSON;
    clock.advance(CEREMONY_LIFETIME);
    const late = await ada.post("/api/setup/verify", { credential: newPasskey().register(options) });
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual({ code: "ceremony_expired" });
    expect(await (await get("/api/status")).json()).toMatchObject({ setupRequired: true });
  });

  it("lets an invitation link work for seventy-two hours", async () => {
    const ada = new Browser();
    const passkey = newPasskey();
    await setUp(ada, passkey);
    const invite = async () =>
      (await (await ada.post("/api/invitations", {}, await confirmed({ browser: ada, passkey, id: "" }))).json()) as {
        token: string;
      };
    const first = await invite();
    const second = await invite();
    clock.advance(INVITATION_LIFETIME - 60_000);
    expect((await post("/api/invitations/check", { token: first.token })).status).toBe(204);
    expect((await post("/api/invitations/options", { token: first.token, name: "Grace" })).status).toBe(200);
    clock.advance(60_000);
    expect((await post("/api/invitations/check", { token: second.token })).status).toBe(404);
    const expired = await post("/api/invitations/options", { token: second.token, name: "Grace" });
    expect(expired.status).toBe(404);
    expect(await expired.json()).toEqual({ code: "invalid_invitation" });
  });
});
