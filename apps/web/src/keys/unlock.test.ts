import { ageStreamEncryption, type KeyPair } from "@pitrus/core";
import { startAuthentication } from "@simplewebauthn/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiFailure, type Installation, type SealedAccount } from "../api.js";
import { state } from "../session.js";
import { closeInVault, prepareBrowser, setBound, useVaultStore, vaultState } from "./browser-vault.js";
import { MemoryStore } from "./browser-vault.test-support.js";
import { randomBytes, toBase64url, utf8 } from "./encoding.js";
import { answerPassphrase, cancelPassphrase, passphrasePrompt } from "./passphrase-prompt.js";
import { makePassword } from "./password.js";
import { seal } from "./sealing.js";
import { lightConfirmation, signInWithPasskey, signInWithPassword, unlockKeys } from "./unlock.js";

vi.mock("@simplewebauthn/browser", async (load) => ({
  ...(await load<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: () => true,
  startAuthentication: vi.fn(),
}));

/** Costs far below the real ones, so that the tests do not wait on Argon2id: password.test.ts runs the real ones. */
vi.mock("@pitrus/core", async (load) => ({
  ...(await load<typeof import("@pitrus/core")>()),
  PASSWORD_COSTS: { t: 2, m: 64, p: 2 },
}));

vi.mock("../api.js", async (load) => ({
  ...(await load<typeof import("../api.js")>()),
  api: {
    signInOptions: vi.fn(),
    signInVerify: vi.fn(),
    passwordSignInOptions: vi.fn(),
    passwordSignInVerify: vi.fn(),
    passwordSignInCode: vi.fn(),
    unlockOptions: vi.fn(),
    unlockVerify: vi.fn(),
    confirm: vi.fn(),
    reopenKeys: vi.fn(),
    installation: vi.fn(),
  },
}));

const ACCOUNT = { installationId: "installation-one", accountId: "account-ada" };
const PASSKEY = "passkey-one";
const PASSPHRASE = "correct horse battery";
const HALF = toBase64url(randomBytes(32));

let pair: KeyPair;
let prfOutput: Uint8Array;
let sealed: SealedAccount;

/** The passkey answers, with its PRF output when it has one. */
function passkeyAnswers(output: Uint8Array | undefined): void {
  vi.mocked(startAuthentication).mockImplementation(() =>
    Promise.resolve({
      id: PASSKEY,
      clientExtensionResults:
        output === undefined ? {} : { prf: { results: { first: Uint8Array.from(output).buffer } } },
    } as unknown as Awaited<ReturnType<typeof startAuthentication>>),
  );
}

function installation(level: "simple" | "strict"): Installation {
  const keyOpening = level === "strict" ? { level } : { level, duration: "until_sign_out" as const };
  return { ...ACCOUNT, keyOpening, remembered: false } as unknown as Installation;
}

/** What a sign-in answers at the simple level, bound to the browser that gave its key. */
function signInAnswers(keys: SealedAccount | null): void {
  vi.mocked(api.signInOptions).mockResolvedValue({ challenge: "", extensions: { prf: {} } });
  vi.mocked(api.signInVerify).mockResolvedValue({ account: { id: "ada", name: "Ada" }, vaultHalf: HALF, keys });
  vi.mocked(api.installation).mockResolvedValue(installation("simple"));
}

beforeEach(async () => {
  vi.resetAllMocks();
  useVaultStore(new MemoryStore());
  setBound(false);
  state.installation = installation("simple");
  pair = await ageStreamEncryption.generateKeyPair();
  prfOutput = randomBytes(32);
  const text = utf8(pair.privateKey.reveal());
  sealed = {
    credentialId: PASSKEY,
    publicKey: pair.publicKey,
    passkeyCopy: await seal(text, { prfOutput }, { ...ACCOUNT, protectorId: PASSKEY }),
    passphraseCopy: null,
    masterKey: null,
    platformKey: null,
    signingKeys: {},
    withoutRescueCopy: null,
  };
  passkeyAnswers(prfOutput);
  vi.mocked(api.reopenKeys).mockResolvedValue({ ...sealed, vaultHalf: HALF });
  vi.mocked(api.unlockVerify).mockResolvedValue({ ...sealed, confirmation: "token", vaultHalf: null });
  vi.mocked(api.confirm).mockResolvedValue({ credentialId: PASSKEY, confirmation: "token", expiresAt: "" });
});

describe("signing in at the simple level", () => {
  it("opens the keys with the same gesture: no action asks for the passkey after", async () => {
    signInAnswers(sealed);
    await signInWithPasskey();
    expect(await vaultState()).toMatchObject({ holdsKey: true });
    const [answer, browserKey] = vi.mocked(api.signInVerify).mock.calls[0] ?? [];
    expect(answer?.clientExtensionResults).toEqual({});
    expect(browserKey).toBe((await vaultState())?.publicKey);

    vi.mocked(startAuthentication).mockClear();
    const keys = await unlockKeys();
    expect(keys.confirmation).toBeUndefined();
    expect(await lightConfirmation()).toBeUndefined();
    expect(startAuthentication).not.toHaveBeenCalled();
    // An action that destroys something still asks for it.
    expect(await keys.confirmed()).toBe("token");
    expect(startAuthentication).toHaveBeenCalledOnce();
  });

  it("asks for the passphrase when the passkey opens no key, and signs in even if it is not given", async () => {
    const text = utf8(pair.privateKey.reveal());
    const costs = { t: 1, m: 8, p: 1 };
    const passphraseCopy = await seal(
      text,
      { passphrase: PASSPHRASE },
      { ...ACCOUNT, protectorId: "passphrase" },
      costs,
    );
    const withPassphrase = { ...sealed, passkeyCopy: null, passphraseCopy };
    passkeyAnswers(undefined);

    signInAnswers(withPassphrase);
    const cancelled = signInWithPasskey();
    await vi.waitFor(() => {
      expect(passphrasePrompt.open).toBe(true);
    });
    cancelPassphrase();
    await cancelled;
    expect(await vaultState()).toMatchObject({ holdsKey: false });

    const given = signInWithPasskey();
    await vi.waitFor(() => {
      expect(passphrasePrompt.open).toBe(true);
    });
    answerPassphrase(PASSPHRASE);
    await given;
    expect(await vaultState()).toMatchObject({ holdsKey: true });
  });

  it("signs in, and no more, where the browser stores nothing", async () => {
    const store = new MemoryStore();
    store.refuses = true;
    useVaultStore(store);
    signInAnswers(null);
    await signInWithPasskey();
    expect(vi.mocked(api.signInVerify).mock.calls[0]?.[1]).toBeUndefined();
  });
});

describe("signing in with a password", () => {
  const PASSWORD = "seven lanterns over the quay";
  const options = { installationId: ACCOUNT.installationId, challenge: toBase64url(randomBytes(32)) };

  /** What the server answers for an account whose password seals its key. */
  async function passwordAccount(): Promise<SealedAccount> {
    const text = utf8(pair.privateKey.reveal());
    const { password, sealed: copy } = await makePassword(PASSWORD, text, ACCOUNT);
    const { salt, t, m, p } = password;
    vi.mocked(api.passwordSignInOptions).mockResolvedValue({ ...options, kdf: { name: "argon2id", salt, t, m, p } });
    vi.mocked(api.installation).mockResolvedValue(installation("simple"));
    return { ...sealed, credentialId: null, passkeyCopy: null, passphraseCopy: copy };
  }

  beforeEach(() => {
    vi.stubGlobal("location", { origin: "https://pitrus.example.test" });
  });

  it("opens the keys with the password typed once, after the code, asked again when it is wrong", async () => {
    const keys = await passwordAccount();
    vi.mocked(api.passwordSignInVerify).mockResolvedValue({ codeAwaited: true });
    vi.mocked(api.passwordSignInCode)
      .mockRejectedValueOnce(new ApiFailure("totp_refused"))
      .mockResolvedValue({ account: { id: "ada", name: "Ada" }, vaultHalf: HALF, keys });
    const askCode = vi.fn((error?: string) => Promise.resolve(error === undefined ? "111111" : "222222"));
    await signInWithPassword("Ada", PASSWORD, askCode);

    expect(askCode.mock.calls).toEqual([[undefined], ["totp_refused"]]);
    const browserKey = (await vaultState())?.publicKey;
    expect(vi.mocked(api.passwordSignInCode).mock.calls).toEqual([
      ["111111", browserKey],
      ["222222", browserKey],
    ]);
    expect(await vaultState()).toMatchObject({ holdsKey: true });
    expect(passphrasePrompt.open).toBe(false);
    // Neither the password nor what it derives goes to the server.
    const sent = JSON.stringify([
      vi.mocked(api.passwordSignInOptions).mock.calls,
      vi.mocked(api.passwordSignInVerify).mock.calls,
    ]);
    expect(sent).not.toContain("lanterns");
  });

  it("stops at a refusal: no code is asked, and this browser keeps nothing", async () => {
    await passwordAccount();
    vi.mocked(api.passwordSignInVerify).mockRejectedValue(new ApiFailure("password_refused"));
    const askCode = vi.fn(() => Promise.resolve(""));
    await expect(signInWithPassword("Ada", "another one entirely", askCode)).rejects.toMatchObject({
      code: "password_refused",
    });
    expect(askCode).not.toHaveBeenCalled();
    expect(await vaultState()).toBeUndefined();
  });

  it("answers nothing to a server that asks for lower costs", async () => {
    await passwordAccount();
    const salt = toBase64url(randomBytes(16));
    vi.mocked(api.passwordSignInOptions).mockResolvedValue({
      ...options,
      kdf: { name: "argon2id", salt, t: 1, m: 64, p: 2 },
    });
    await expect(signInWithPassword("Ada", PASSWORD, () => Promise.resolve(""))).rejects.toMatchObject({
      code: "password_costs_refused",
    });
    expect(api.passwordSignInVerify).not.toHaveBeenCalled();
  });
});

describe("unlocking the keys", () => {
  it("asks for the passkey at each action at the strict level, and remembers nothing", async () => {
    state.installation = installation("strict");
    for (let action = 0; action < 2; action++) {
      expect((await unlockKeys()).confirmation).toBe("token");
    }
    expect(startAuthentication).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.unlockVerify).mock.calls.every(([, browserKey]) => browserKey === undefined)).toBe(true);
    expect(await vaultState()).toBeUndefined();
  });

  it("has the browser remember them at the simple level, from the first passkey on", async () => {
    vi.mocked(api.unlockVerify).mockResolvedValue({ ...sealed, confirmation: "token", vaultHalf: HALF });
    expect((await unlockKeys()).confirmation).toBe("token");
    expect((await unlockKeys()).confirmation).toBeUndefined();
    expect(startAuthentication).toHaveBeenCalledOnce();
  });

  it("falls back on the passkey once the server no longer knows the browser, or the account key changed", async () => {
    const browser = await prepareBrowser();
    await browser?.adopt();
    await closeInVault(pair.privateKey.reveal(), HALF, ACCOUNT);
    vi.mocked(api.reopenKeys).mockRejectedValueOnce(new ApiFailure("browser_not_remembered"));
    expect((await unlockKeys()).confirmation).toBe("token");

    const other = await ageStreamEncryption.generateKeyPair();
    vi.mocked(api.reopenKeys).mockResolvedValueOnce({ ...sealed, publicKey: other.publicKey, vaultHalf: HALF });
    expect((await unlockKeys()).confirmation).toBe("token");
  });

  it("says a failure of the server, without asking for the passkey instead", async () => {
    await (await prepareBrowser())?.adopt();
    await closeInVault(pair.privateKey.reveal(), HALF, ACCOUNT);
    vi.mocked(api.reopenKeys).mockRejectedValueOnce(new ApiFailure("network"));
    await expect(unlockKeys()).rejects.toEqual(new ApiFailure("network"));
    expect(startAuthentication).not.toHaveBeenCalled();
  });
});
