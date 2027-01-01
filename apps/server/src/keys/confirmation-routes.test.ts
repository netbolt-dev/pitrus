import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { ModulesContainer } from "@nestjs/core";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { codeOf, confirmedWith, fromElsewhere, setUpWithPassword } from "../accounts/passwords.test-support.js";
import { app, Browser, clock, startServer, stopServer } from "../server.test-support.js";
import { CONFIRMATION_HEADER, CONFIRMATION_RULE, type ConfirmationRule } from "./confirmations.js";
import { code, firstAdmin } from "./keys.test-support.js";

// Every route that writes, read from the metadata of Nest (docs/adr/0011): each says whether it needs a fresh
// confirmation, or why it does without. A route added later without either fails here, and so does a route that says
// it needs one and lets a session through without it.

beforeEach(startServer);
afterEach(stopServer);

const PASSWORD = "seven lanterns over the quay";

const WRITES = new Set<RequestMethod>([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

/** Why a route that writes does without a confirmation: one reason per route, here and in its decorator. */
const EXEMPT: Record<string, string> = {
  "POST /api/setup/options": "creates the first account: there is no session yet",
  "POST /api/setup/verify": "creates the first account: there is no session yet",
  "POST /api/setup/password/options": "creates the first account: there is no session yet",
  "POST /api/setup/password/verify": "creates the first account: there is no session yet",
  "POST /api/invitations/password/options": "accepts an invitation: there is no session yet",
  "POST /api/invitations/password/verify": "accepts an invitation: there is no session yet",
  "POST /api/sign-in/password/options": "signs in: there is no session yet",
  "POST /api/sign-in/password/verify": "signs in: there is no session yet",
  "POST /api/sign-in/password/code": "signs in: there is no session yet",
  "POST /api/invitations/check": "checks an invitation: there is no session yet",
  "POST /api/invitations/options": "accepts an invitation: there is no session yet",
  "POST /api/invitations/verify": "accepts an invitation: there is no session yet",
  "POST /api/session/challenge": "gives a challenge that only the browser bound to the session can sign",
  "POST /api/keys/reopen": "gives sealed forms to the browser that signed for them; changes nothing",
  "POST /api/sign-in/options": "signs in: there is no session yet",
  "POST /api/sign-in/verify": "signs in: there is no session yet",
  "POST /api/sign-in/recovery-code": "signs in: there is no session yet",
  "POST /api/sign-out": "ends the session: it only takes away",
  "POST /api/account/passkeys/options": "starts a ceremony; the passkey it registers needs a confirmation",
  "POST /api/account/password/totp": "shows a TOTP secret, kept only with a password that needs a confirmation",
  "POST /api/account/totp": "ends what a confirmation started, with a code of the secret it showed",
  "POST /api/keys/unlock/options": "starts the ceremony that confirms",
  "POST /api/keys/unlock/password/options": "starts the ceremony that confirms",
  "POST /api/keys/unlock/verify": "is the ceremony that confirms: it gives a confirmation",
  "POST /api/keys/confirm": "is the ceremony that confirms: it gives a confirmation",
  "POST /api/keys/master-key/challenge": "gives a challenge; the change that uses it needs a confirmation",
  "POST /api/keys/rescue/options": "gives a challenge, and copies that only the master key of the rescue file opens",
  "POST /api/keys/rescue-copies":
    "fills what is missing with copies that only the agents' own keys sign: no session can forge one",
  "POST /api/platform-key/handover": "hands the platform key over for a while, in memory; changes nothing kept",
  "DELETE /api/platform-key": "forgets the platform key held in memory: it only takes away",
  "POST /api/agents/:id/signing-key": "hands an agent's signing key over for a while, in memory; changes nothing kept",
  "POST /api/procedures/:id/run":
    "carries out only what was confirmed when the procedure was planned; it may match its agent with the server the platform shows under the agent's name, written to the audit log",
  "POST /api/procedures/:id/clean-up":
    "only removes what the procedure created, or puts back the version an agent ran; it may match its agent with the server the platform shows under the agent's name, written to the audit log",
  "POST /api/procedures/:id/answers": "records what the person did on the platform, which the next run reads",
  "POST /api/manual/databases/check": "reads what the person entered, and changes nothing",
  "POST /api/protections/:id/main-password":
    "hands a database's main password over for a while, in memory; changes nothing kept",
  "POST /api/procedures/:id/chain-keys":
    "hands the keys of a restore's chains over for a while, in memory; changes nothing kept",
  "POST /api/restored/:id/keep": "moves the date until which a copy is proposed to be kept; deletes nothing",
  "POST /api/restored/:id/copy-back-check": "plans a check that reads the copy and the original, and changes nothing",
  "POST /api/monitoring/check": "reads the repository now: it changes no setting and no key",
  "POST /api/retention/check": "checks what the storage's key may do, by deleting a key that holds no object",
  "POST /api/retention/preview": "computes what a change would delete: it changes nothing",
  "POST /api/retention/databases/:id/preview": "computes what a change would delete: it changes nothing",
  "POST /api/tool-backup/run": "makes a tool backup now: it changes no setting and no key",
  "POST /api/update/check": "reads which version is the newest: it changes no setting and no key",
  "POST /api/tool-backup/certificate":
    "takes a certificate that only the certification key signs: no session can forge it",
  "POST /api/setup/restore/backups": "restores the tool data before any account exists: there is no session yet",
  "POST /api/setup/restore": "restores the tool data before any account exists: there is no session yet",
};

interface Route {
  readonly name: string;
  readonly method: RequestMethod;
  readonly path: string;
  readonly rule: ConfirmationRule | undefined;
}

function join(...parts: unknown[]): string {
  const segments = parts.flatMap((part) => (typeof part === "string" ? part.split("/") : [])).filter(Boolean);
  return `/${segments.join("/")}`;
}

/** The routes that write, from the controllers the application registered. */
function writingRoutes(): Route[] {
  const routes: Route[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (controller === null) {
        continue;
      }
      const prefix: unknown = Reflect.getMetadata(PATH_METADATA, controller);
      const prototype = controller.prototype as Record<string, unknown>;
      for (const key of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[key];
        if (key === "constructor" || typeof handler !== "function") {
          continue;
        }
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined || !WRITES.has(method)) {
          continue;
        }
        const path = join(prefix, Reflect.getMetadata(PATH_METADATA, handler));
        routes.push({
          name: `${RequestMethod[method]} ${path}`,
          method,
          path,
          rule: Reflect.getMetadata(CONFIRMATION_RULE, handler) as ConfirmationRule | undefined,
        });
      }
    }
  }
  return routes;
}

describe("every route that writes", () => {
  it("needs a confirmation, or names why it does without", () => {
    const routes = writingRoutes();
    expect(routes.length).toBeGreaterThan(30);
    for (const route of routes) {
      expect(route.rule, `${route.name} says nothing of confirmations`).toBeDefined();
      if (route.rule?.kind === "exempt") {
        expect(EXEMPT[route.name], `${route.name} does without a confirmation, unlisted`).toBe(route.rule.reason);
      } else {
        expect(EXEMPT[route.name], `${route.name} is listed as exempt, but needs a confirmation`).toBeUndefined();
      }
    }
    // Every exemption listed is a route that exists.
    expect(Object.keys(EXEMPT).filter((name) => !routes.some((route) => route.name === name))).toEqual([]);
  });

  /** The three ways to sign in (docs/adr/0057): each signs an account in, then confirms one change. */
  const WAYS = {
    "a passkey": async () => {
      const ada = await firstAdmin();
      const confirmation = async () => {
        const started = await ada.browser.post("/api/keys/unlock/options", {}, fromElsewhere());
        const credential = ada.passkey.authenticate((await started.json()) as PublicKeyCredentialRequestOptionsJSON);
        const given = await ada.browser.post("/api/keys/confirm", { credential }, fromElsewhere());
        return { [CONFIRMATION_HEADER]: ((await given.json()) as { confirmation: string }).confirmation };
      };
      return { browser: ada.browser, confirmation };
    },
    "a password": async () => {
      const browser = new Browser();
      await setUpWithPassword(browser, PASSWORD);
      return { browser, confirmation: () => confirmedWith(browser, PASSWORD) };
    },
    "a password and its code": async () => {
      const browser = new Browser();
      const secret = (await setUpWithPassword(browser, PASSWORD, { totp: true })) ?? "";
      const confirmation = () => {
        // Each code serves once: the next change waits for the next one.
        clock.advance(30_000);
        return confirmedWith(browser, PASSWORD, codeOf(secret));
      };
      return { browser, confirmation };
    },
  };

  // Real work in each: some two hundred requests, one after the other, five for each route. 250 ms alone; more than the
  // 5 s of Vitest once the machine is loaded, since each request waits its turn. The clock is the test's.
  it.each(Object.entries(WAYS))(
    "that needs a confirmation wants one of %s, used once, before it reads the request",
    { timeout: 30_000 },
    async (_way, signIn) => {
      const { browser, confirmation } = await signIn();
      const guarded = writingRoutes().filter((route) => route.rule?.kind === "confirmed");
      expect(guarded.length).toBeGreaterThanOrEqual(17);
      // Turning the TOTP off changes what confirms: it comes last.
      const last = (route: Route) => Number(route.name === "DELETE /api/account/totp");
      for (const route of guarded.sort((one, other) => last(one) - last(other))) {
        const path = route.path.replace(/:\w+/gu, "some-id");
        const send = (headers: Record<string, string> = {}) =>
          route.method === RequestMethod.DELETE
            ? browser.delete(path, { ...fromElsewhere(), ...headers })
            : route.method === RequestMethod.PUT
              ? browser.put(path, {}, { ...fromElsewhere(), ...headers })
              : browser.post(path, {}, { ...fromElsewhere(), ...headers });
        expect(await code(await send()), route.name).toBe("confirmation_required");
        const token = await confirmation();
        const done = await send(token);
        if (done.status !== 204) expect(await code(done), route.name).not.toBe("confirmation_required");
        expect(await code(await send(token)), `${route.name}, again`).toBe("confirmation_required");
      }
    },
  );
});
