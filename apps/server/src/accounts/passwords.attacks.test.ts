import { beforeEach, afterEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { accountKeys, accounts, passwords, totpSecrets } from "../database/schema.js";
import {
  app,
  auditRows,
  Browser,
  clock,
  newPasskey,
  recoveryCodesOf,
  SETUP_TOKEN,
  setUp,
  startServer,
  stopServer,
} from "../server.test-support.js";
import type { PasswordSetup } from "./accounts.service.js";
import type { PasswordOptions } from "./passwords.service.js";
import {
  answerFor,
  codeOf,
  fromElsewhere,
  giveCode,
  newAccountWith,
  newPasswordFor,
  passwordOptions,
  setUpWithPassword,
  signInWith,
} from "./passwords.test-support.js";

// What a password and its code must hold against (docs/adr/0057).

const PASSWORD = "seven lanterns over the quay";
const WRONG = "seven lanterns under the quay";
const STEP = 30_000;
const MINUTE = 60_000;

beforeEach(startServer);
afterEach(stopServer);

const database = () => app.get<Database>(DATABASE);
const read = async (response: Response) => ({ status: response.status, body: await response.json() });

/** An answer sent for the ceremony this browser started. */
function send(browser: Browser, signature: string): Promise<Response> {
  return browser.post("/api/sign-in/password/verify", { signature }, fromElsewhere());
}

async function optionsFor(browser: Browser, name = "Ada"): Promise<PasswordOptions> {
  return (await (await passwordOptions(browser, name)).json()) as PasswordOptions;
}

describe("signing in with a password", () => {
  it("opens a session with the name typed in any case, and another password opens none", async () => {
    await setUpWithPassword(new Browser(), PASSWORD);
    const browser = new Browser();
    expect(await read(await signInWith(browser, "Ada", WRONG))).toEqual({
      status: 401,
      body: { code: "password_refused" },
    });
    expect(await browser.signedIn()).toBe(false);
    expect((await signInWith(browser, "  aDA ", PASSWORD)).status).toBe(200);
    expect(await (await browser.get("/api/session")).json()).toMatchObject({
      account: { name: "Ada" },
      method: "password",
    });
    expect(auditRows().map((row) => [row.action, row.details])).toEqual(
      expect.arrayContaining([
        ["sign_in_failed", { method: "password" }],
        ["signed_in", { method: "password" }],
      ]),
    );
  });

  it("refuses an answer sent again, and one given to an earlier challenge", async () => {
    await setUpWithPassword(new Browser(), PASSWORD);
    const browser = new Browser();
    const first = await optionsFor(browser);
    const signature = answerFor(PASSWORD, first);
    expect((await send(browser.stolen(), signature)).status).toBe(200);
    // The same ceremony, whose cookie the browser still holds.
    expect(await read(await send(browser, signature))).toEqual({ status: 400, body: { code: "ceremony_expired" } });

    await optionsFor(browser);
    expect(await read(await send(browser, signature))).toEqual({ status: 401, body: { code: "password_refused" } });
  });

  it("refuses an answer after five minutes", async () => {
    await setUpWithPassword(new Browser(), PASSWORD);
    const browser = new Browser();
    const signature = answerFor(PASSWORD, await optionsFor(browser));
    clock.advance(5 * MINUTE);
    expect(await read(await send(browser, signature))).toEqual({ status: 400, body: { code: "ceremony_expired" } });
  });

  it("refuses an answer given to another site, to another installation, or for a confirmation", async () => {
    await setUpWithPassword(new Browser(), PASSWORD);
    for (const elsewhere of [
      { origin: "https://pitrus.example.test" },
      { installationId: "another-installation" },
      { use: "confirmation" as const },
    ]) {
      const browser = new Browser();
      const signature = answerFor(PASSWORD, await optionsFor(browser), elsewhere);
      expect(await read(await send(browser, signature))).toEqual({ status: 401, body: { code: "password_refused" } });
    }
  });

  it("answers a name it does not know, or one without a password, as it answers the others", async () => {
    await setUp(new Browser(), newPasskey());
    database()
      .insert(accounts)
      .values({ id: "grace", name: "Grace", role: "administrator", userHandle: "handle-grace", createdAt: "" })
      .run();
    const { password } = newPasswordFor(PASSWORD);
    database()
      .insert(passwords)
      .values({ ...password, accountId: "grace", comparedName: "grace", createdAt: "" })
      .run();

    // Grace has a password, Ada a passkey only, and nobody is called Nobody.
    const answers = new Map<string, PasswordOptions>();
    for (const name of ["Grace", "Ada", "Nobody"]) answers.set(name, await optionsFor(new Browser(), name));
    const shape = ({ kdf, ...rest }: PasswordOptions) => ({
      keys: Object.keys(rest),
      kdf: { ...kdf, salt: kdf.salt.length },
      challenge: rest.challenge.length,
      installationId: rest.installationId,
    });
    const [grace, ada, nobody] = [...answers.values()].map(shape);
    expect(ada).toEqual(grace);
    expect(nobody).toEqual(grace);
    // The salt of a name stays the same, whatever the case it is typed in, and differs from another's.
    expect((await optionsFor(new Browser(), " NOBODY ")).kdf.salt).toBe(answers.get("Nobody")?.kdf.salt);
    expect(answers.get("Ada")?.kdf.salt).not.toBe(answers.get("Nobody")?.kdf.salt);

    const refusals = await Promise.all(
      ["Grace", "Ada", "Nobody"].map(async (name) => read(await signInWith(new Browser(), name, WRONG))),
    );
    expect(refusals).toEqual(Array.from({ length: 3 }, () => ({ status: 401, body: { code: "password_refused" } })));
  });

  it("holds a name back after five failures in a row, from any address, known or not", async () => {
    await setUpWithPassword(new Browser(), PASSWORD);
    for (const name of ["Nobody", "Ada"]) {
      for (let failure = 0; failure < 5; failure++) {
        expect((await signInWith(new Browser(), name, WRONG)).status).toBe(401);
      }
      const waits: number[] = [];
      for (let failure = 0; failure < 7; failure++) {
        const held = await read(await passwordOptions(new Browser(), name));
        expect(held).toMatchObject({ status: 429, body: { code: "sign_in_held" } });
        const { retryAfter } = held.body as { retryAfter: number };
        waits.push(retryAfter);
        clock.advance(retryAfter * 1000);
        expect((await signInWith(new Browser(), name, WRONG)).status).toBe(401);
      }
      expect(waits).toEqual([30, 60, 120, 240, 480, 900, 900]);
    }
    // The right password waits like the others.
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(429);
    clock.advance(15 * MINUTE);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(200);
    // A complete sign-in clears the count: one more failure waits for nothing.
    expect((await signInWith(new Browser(), "Ada", WRONG)).status).toBe(401);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(200);
  });

  it("holds back the answers of the ceremonies started before the wait", async () => {
    await setUpWithPassword(new Browser(), PASSWORD);
    const started = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const browser = new Browser();
        return { browser, options: await optionsFor(browser) };
      }),
    );
    const statuses: number[] = [];
    for (const { browser, options } of started) {
      statuses.push((await send(browser, answerFor(WRONG, options))).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
  });

  it("still opens with a recovery code while its name is held back", async () => {
    const browser = new Browser();
    const started = await browser.post("/api/setup/password/options", {
      setupToken: SETUP_TOKEN,
      name: "Ada",
      totp: false,
    });
    expect(started.status).toBe(200);
    const created = await browser.post("/api/setup/password/verify", await newAccountWith(PASSWORD));
    const { confirmation } = (await created.json()) as { confirmation: string };
    const recoveryCodes = await recoveryCodesOf(browser, confirmation);
    for (let failure = 0; failure < 5; failure++) await signInWith(new Browser(), "Ada", WRONG);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(429);
    const code = recoveryCodes[0] ?? "";
    expect((await new Browser().post("/api/sign-in/recovery-code", { codes: [code] })).status).toBe(200);
  });
});

describe("the TOTP code", () => {
  async function withTotp(): Promise<string> {
    const secret = await setUpWithPassword(new Browser(), PASSWORD, { totp: true });
    // The code that proved the application is used up.
    clock.advance(2 * STEP);
    return secret ?? "";
  }

  it("is asked once the password is right, and the sealed keys leave after both", async () => {
    const secret = await withTotp();
    const browser = new Browser();
    expect(await read(await signInWith(browser, "Ada", PASSWORD))).toEqual({
      status: 200,
      body: { codeAwaited: true },
    });
    expect(await browser.signedIn()).toBe(false);
    expect((await giveCode(browser, codeOf(secret))).status).toBe(200);
    expect(await browser.signedIn()).toBe(true);
    expect(auditRows().at(-1)).toMatchObject({ action: "signed_in", details: { method: "password_totp" } });
  });

  it("is typed again after a mistake, without the password", async () => {
    const secret = await withTotp();
    const browser = new Browser();
    await signInWith(browser, "Ada", PASSWORD);
    expect(await read(await giveCode(browser, codeOf(secret, 5)))).toEqual({
      status: 401,
      body: { code: "totp_refused" },
    });
    expect((await giveCode(browser, codeOf(secret))).status).toBe(200);
    // The ceremony ended with it.
    clock.advance(STEP);
    expect(await read(await giveCode(browser.stolen(), codeOf(secret)))).toMatchObject({ status: 400 });
  });

  it("serves once, for every browser, and no earlier code serves after it", async () => {
    const secret = await withTotp();
    const [first, second] = [new Browser(), new Browser()];
    await signInWith(first, "Ada", PASSWORD);
    await signInWith(second, "Ada", PASSWORD);
    const code = codeOf(secret);
    expect((await giveCode(first, code)).status).toBe(200);
    expect((await giveCode(second, code)).status).toBe(401);
    expect((await giveCode(second, codeOf(secret, -1))).status).toBe(401);
    clock.advance(STEP);
    expect((await giveCode(second, codeOf(secret))).status).toBe(200);
  });

  it("is refused without the password, and the code that proved the application does not sign in", async () => {
    const secret = await setUpWithPassword(new Browser(), PASSWORD, { totp: true });
    const browser = new Browser();
    expect(await read(await giveCode(browser, codeOf(secret ?? "")))).toEqual({
      status: 400,
      body: { code: "ceremony_expired" },
    });
    await signInWith(browser, "Ada", PASSWORD);
    expect((await giveCode(browser, codeOf(secret ?? ""))).status).toBe(401);
  });

  it("is counted with the password: starting again with it clears nothing", async () => {
    const secret = await withTotp();
    for (let failure = 0; failure < 5; failure++) {
      const browser = new Browser();
      expect((await signInWith(browser, "Ada", PASSWORD)).status).toBe(200);
      expect((await giveCode(browser, codeOf(secret, 10))).status).toBe(401);
    }
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(429);
  });

  it("is held back too, right or wrong, once the name is", async () => {
    const secret = await withTotp();
    const browser = new Browser();
    await signInWith(browser, "Ada", PASSWORD);
    for (let failure = 0; failure < 5; failure++) {
      expect((await giveCode(browser, codeOf(secret, 10))).status).toBe(401);
    }
    expect(await read(await giveCode(browser, codeOf(secret)))).toMatchObject({
      status: 429,
      body: { code: "sign_in_held", retryAfter: 30 },
    });
  });
});

describe("an account created with a password", () => {
  const start = (browser: Browser, totp: boolean, name = "Ada") =>
    browser.post("/api/setup/password/options", { setupToken: SETUP_TOKEN, name, totp });

  it("comes with its key and its code, or not at all", async () => {
    const browser = new Browser();
    const setup = (await (await start(browser, true)).json()) as PasswordSetup;
    const secret = setup.totp?.secret ?? "";
    for (const code of [undefined, codeOf(secret, 5)]) {
      const refused = await browser.post("/api/setup/password/verify", await newAccountWith(PASSWORD, code));
      expect(await read(refused)).toEqual({ status: 401, body: { code: "totp_refused" } });
    }
    for (const table of [accounts, accountKeys, passwords, totpSecrets]) {
      expect(database().select().from(table).all()).toEqual([]);
    }
    expect(auditRows()).toEqual([]);

    const created = await browser.post("/api/setup/password/verify", await newAccountWith(PASSWORD, codeOf(secret)));
    expect(created.status).toBe(200);
    // The recovery codes come later, with the rescue file.
    expect(await created.json()).not.toHaveProperty("recoveryCodes");
    for (const table of [accounts, accountKeys, passwords, totpSecrets]) {
      expect(database().select().from(table).all()).toHaveLength(1);
    }
    expect(database().select().from(accounts).get()?.id).toBe(setup.accountId);
    expect(await browser.signedIn()).toBe(true);
  });

  it("is the first one only, with the setup token", async () => {
    const browser = new Browser();
    const wrong = { setupToken: "not-the-token", name: "Eve", totp: false };
    expect((await browser.post("/api/setup/password/options", wrong)).status).toBe(401);
    // Two people start at once: the second to finish finds the place taken.
    const late = new Browser();
    await start(late, false, "Eve");
    await setUpWithPassword(browser, PASSWORD);
    const refused = await late.post("/api/setup/password/verify", await newAccountWith(PASSWORD));
    expect(await read(refused)).toEqual({ status: 409, body: { code: "setup_done" } });
    expect((await start(new Browser(), false)).status).toBe(409);
  });

  it("refuses costs of Argon2id below those of Pitrus, and a copy of the key under another salt", async () => {
    const browser = new Browser();
    await start(browser, false);
    const account = await newAccountWith(PASSWORD);
    const kdf = account.accountKey.sealed.kdf;
    for (const changed of [
      { ...account, password: { ...account.password, t: 2 } },
      { ...account, password: { ...account.password, m: 19 * 1024 } },
      { ...account, password: { ...account.password, verifyingKey: "not-a-key" } },
      {
        ...account,
        accountKey: { ...account.accountKey, sealed: { ...account.accountKey.sealed, kdf: { ...kdf, t: 4 } } },
      },
      { ...account, password: { ...account.password, salt: newPasswordFor(PASSWORD).password.salt } },
    ]) {
      expect((await browser.post("/api/setup/password/verify", changed)).status).toBe(400);
    }
    expect((await browser.post("/api/setup/password/verify", account)).status).toBe(200);
  });

  it("leaves no secret in the audit log, and the TOTP secret in no answer after the first", async () => {
    const browser = new Browser();
    const secret = (await setUpWithPassword(browser, PASSWORD, { totp: true })) ?? "";
    clock.advance(2 * STEP);
    const signedIn = new Browser();
    const signatures = await signInWith(signedIn, "Ada", PASSWORD);
    const code = codeOf(secret);
    const answer = await giveCode(signedIn, code);
    const told = [
      JSON.stringify(auditRows()),
      await signatures.text(),
      await answer.text(),
      ...(await Promise.all(
        ["/api/session", "/api/account", "/api/keys", "/api/installation", "/api/audit-log"].map(async (path) =>
          (await signedIn.get(path)).text(),
        ),
      )),
    ].join("\n");
    const { salt, verifyingKey } = database().select().from(passwords).get() ?? { salt: "", verifyingKey: "" };
    expect(salt).not.toBe("");
    for (const kept of [secret, `"${code}"`, verifyingKey]) expect(told).not.toContain(kept);
  });
});
