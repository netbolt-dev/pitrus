import { agentId, ageStreamEncryption, type KeyPair, openSecret, sealSecret, SigningKey } from "@pitrus/core";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiFailure, type KeysOverview } from "../api.js";
import { state } from "../session.js";
import { useVaultStore } from "./browser-vault.js";
import { MemoryStore } from "./browser-vault.test-support.js";
import { randomBytes } from "./encoding.js";
import { rescueFile } from "./master-key-file.js";
import { endRecovery, recovered } from "./recovered.js";
import {
  giveFile,
  holdsMasterKey,
  recoveredPasskey,
  recoverWithAnotherPasskey,
  recoverWithBackupPassword,
  recoverWithPasskey,
  recoverWithPassword,
  signInWithCodes,
} from "./recovery.js";
import { open } from "./sealing.js";
import { copyContext, secretLabel, signingKeyLabel } from "./unlock.js";

vi.mock("@simplewebauthn/browser", async (load) => ({
  ...(await load<typeof import("@simplewebauthn/browser")>()),
  browserSupportsWebAuthn: () => true,
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));

/** Costs far below the real ones, so that the tests do not wait on Argon2id. */
vi.mock("@pitrus/core", async (load) => ({
  ...(await load<typeof import("@pitrus/core")>()),
  PASSWORD_COSTS: { t: 2, m: 64, p: 2 },
}));

vi.mock("../api.js", async (load) => ({
  ...(await load<typeof import("../api.js")>()),
  api: {
    signInWithRecoveryCodes: vi.fn(),
    keys: vi.fn(),
    rescueOptions: vi.fn(),
    resetAccountKey: vi.fn(),
    passkeyOptions: vi.fn(),
    passkeyVerify: vi.fn(),
    unlockOptions: vi.fn(),
    confirm: vi.fn(),
  },
}));

const CODES = ["ABCD-EFGH-JKLM-NPQR", "2345-6789-ABCD-EFGH"];
const WORDS = {
  intro: "Rescue file of https://pitrus.example.test, kept off the server.",
  codes: "Codes.",
  masterKey: "Key.",
};
const PASSWORD = "seven quiet lamps on the river";
const AGENT = "agent-one";

let master: KeyPair;
let signingKey: SigningKey;
let prfOutput: Uint8Array;
let file: string;

/** A passkey is made, with a PRF output when it can decrypt. */
function passkeyMade(id: string, output: Uint8Array | undefined): void {
  vi.mocked(startRegistration).mockResolvedValue({
    id,
    clientExtensionResults:
      output === undefined
        ? { prf: { enabled: false } }
        : { prf: { enabled: true, results: { first: Uint8Array.from(output).buffer } } },
  } as unknown as Awaited<ReturnType<typeof startRegistration>>);
}

function account(kept: boolean, passphrase = false): void {
  vi.mocked(api.keys).mockResolvedValue({
    masterKey: { publicKey: master.publicKey, kept, createdAt: "" },
    accountKey: { passphrase },
  } as unknown as KeysOverview);
}

async function options(kept: boolean, verifyingKey = signingKey.verifyingKey): Promise<void> {
  vi.mocked(api.rescueOptions).mockResolvedValue({
    challenge: "Y2hhbGxlbmdl",
    installationId: "installation-one",
    masterKey: { publicKey: master.publicKey, kept },
    signingKeys: {
      [AGENT]: {
        sealed: await sealSecret(signingKey.toText().reveal(), master.publicKey, {
          ...signingKeyLabel(AGENT),
          agent: agentId(AGENT),
        }),
        verifyingKey,
      },
    },
  });
}

/** What the server was given last. */
function sentReset() {
  const [reset, token] = vi.mocked(api.resetAccountKey).mock.lastCall ?? [];
  if (reset === undefined) throw new Error("Nothing was sent.");
  return { ...reset, token };
}

/** The new account key, opened from its sealed copy. */
async function accountKeyFrom(opener: Parameters<typeof open>[1], protectorId: string) {
  const text = new TextDecoder().decode(await open(sentReset().copy.sealed, opener, copyContext(protectorId)));
  const { PrivateKey } = await import("@pitrus/core");
  return PrivateKey.parse(text);
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal("location", { hostname: "localhost", origin: "https://localhost" });
  endRecovery();
  useVaultStore(new MemoryStore());
  state.installation = {
    installationId: "installation-one",
    accountId: "account-ada",
    rpId: "localhost",
    waysIn: { passkeys: 0, password: false, totp: false },
  } as unknown as typeof state.installation;
  master = await ageStreamEncryption.generateKeyPair();
  signingKey = SigningKey.generate();
  prfOutput = randomBytes(32);
  file = rescueFile(master, CODES, new Date("2026-12-26T10:00:00Z"), WORDS);
  passkeyMade("passkey-new", prfOutput);
  vi.mocked(api.passkeyOptions).mockResolvedValue({
    challenge: "",
    rp: { id: "localhost", name: "Pitrus" },
  } as unknown as Awaited<ReturnType<typeof api.passkeyOptions>>);
  account(true);
  await options(true);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("giving the rescue file", () => {
  it("sends its codes alone, and keeps its key in memory", async () => {
    await signInWithCodes(file);
    expect(vi.mocked(api.signInWithRecoveryCodes).mock.calls).toEqual([[CODES]]);
    expect(holdsMasterKey()).toBe(true);
    endRecovery();
    expect(holdsMasterKey()).toBe(false);
  });

  it("signs in with a code typed, or a file of codes alone, which leave the backups closed", async () => {
    await signInWithCodes("  abcdefghjklmnpqr ");
    expect(vi.mocked(api.signInWithRecoveryCodes).mock.lastCall).toEqual([["abcdefghjklmnpqr"]]);
    expect(holdsMasterKey()).toBe(false);
    await signInWithCodes(`# Codes\n${CODES.join("\n")}\n`);
    expect(vi.mocked(api.signInWithRecoveryCodes).mock.lastCall).toEqual([CODES]);
    expect(holdsMasterKey()).toBe(false);
    // The file found afterwards still opens them, and another installation's does not.
    const other = await ageStreamEncryption.generateKeyPair();
    await expect(giveFile(rescueFile(other, CODES, new Date(), WORDS))).rejects.toMatchObject({
      reason: "wrong_master_key",
    });
    expect(holdsMasterKey()).toBe(false);
    await giveFile(file);
    expect(holdsMasterKey()).toBe(true);
  });

  it("sends nothing of a text that holds no code", async () => {
    await expect(signInWithCodes("A shopping list.")).rejects.toMatchObject({ code: "not_a_rescue_file" });
    expect(api.signInWithRecoveryCodes).not.toHaveBeenCalled();
  });

  it("keeps no key when no code signs in", async () => {
    vi.mocked(api.signInWithRecoveryCodes).mockRejectedValue(new ApiFailure("invalid_recovery_code"));
    await expect(signInWithCodes(file)).rejects.toMatchObject({ code: "invalid_recovery_code" });
    expect(holdsMasterKey()).toBe(false);
  });
});

describe("making a new way in", () => {
  it("seals to the new account key what the file opens, for a passkey", async () => {
    await signInWithCodes(file);
    expect(await recoverWithPasskey()).toBe("done");
    expect(recoveredPasskey()).toBe("passkey-new");
    const { copy, publicKey, password, rescue, token } = sentReset();
    expect(copy).toMatchObject({ method: "passkey", credentialId: "passkey-new" });
    expect(password).toBeUndefined();
    // Within the fifteen minutes after the code, nothing confirms it: there is nothing left to confirm with.
    expect(token).toBeUndefined();

    const key = await accountKeyFrom({ prfOutput }, "passkey-new");
    expect(publicKey).not.toBe(master.publicKey);
    const opened = await openSecret(rescue?.masterKey ?? "", key, secretLabel("master-key"));
    expect(opened).toBe(master.privateKey.reveal());
    const agent = await openSecret(rescue?.signingKeys[AGENT] ?? "", key, signingKeyLabel(AGENT));
    expect(SigningKey.parse(agent).verifyingKey).toBe(signingKey.verifyingKey);
    // Nothing the server was sent holds a key in clear.
    const sent = JSON.stringify(vi.mocked(api.resetAccountKey).mock.calls);
    expect(sent).not.toContain(master.privateKey.reveal());
    expect(sent).not.toContain(signingKey.toText().reveal());
  });

  it("makes the password that signs in open the key too, with the first code of its TOTP", async () => {
    await signInWithCodes(file);
    await recoverWithPassword(PASSWORD, "123456");
    const { copy, password, code } = sentReset();
    expect(copy.method).toBe("passphrase");
    expect(password).toBeDefined();
    expect(code).toBe("123456");
    await expect(accountKeyFrom({ passphrase: PASSWORD }, "passphrase")).resolves.toBeDefined();
    expect(JSON.stringify(vi.mocked(api.resetAccountKey).mock.calls)).not.toContain(PASSWORD);
  });

  it("does not have an installation keep the master key it chose not to keep", async () => {
    account(false);
    await options(false);
    await signInWithCodes(file);
    await recoverWithPasskey();
    expect(sentReset().rescue?.masterKey).toBeUndefined();
    expect(Object.keys(sentReset().rescue?.signingKeys ?? {})).toEqual([AGENT]);
  });

  it("refuses an agent's copy that is not of its key, and replaces nothing", async () => {
    await options(true, SigningKey.generate().verifyingKey);
    await signInWithCodes(file);
    await expect(recoverWithPasskey()).rejects.toMatchObject({ code: "wrong_secret" });
    expect(api.resetAccountKey).not.toHaveBeenCalled();
  });

  it("makes a new key without the file, that opens nothing yet", async () => {
    await signInWithCodes(CODES[0] ?? "");
    expect(await recoverWithPasskey()).toBe("done");
    expect(sentReset().rescue).toBeUndefined();
    expect(api.rescueOptions).not.toHaveBeenCalled();
  });

  it("keeps the account key that a password of the backups still opens", async () => {
    account(true, true);
    await signInWithCodes(CODES[0] ?? "");
    expect(await recoverWithPasskey()).toBe("password_kept");
    expect(api.resetAccountKey).not.toHaveBeenCalled();
  });

  it("asks for a password of the backups when the passkey only signs in, or for another passkey", async () => {
    passkeyMade("passkey-limited", undefined);
    await signInWithCodes(file);
    expect(await recoverWithPasskey()).toBe("password_needed");
    expect(api.resetAccountKey).not.toHaveBeenCalled();
    await recoverWithBackupPassword(PASSWORD);
    expect(sentReset()).toMatchObject({ copy: { method: "passphrase" } });
    expect(sentReset().password).toBeUndefined();

    passkeyMade("passkey-new", prfOutput);
    expect(await recoverWithAnotherPasskey()).toBe("done");
    expect(sentReset().copy).toMatchObject({ method: "passkey", credentialId: "passkey-new" });
  });

  it("asks the passkey just made to confirm what comes too late, without making another one", async () => {
    await signInWithCodes(file);
    vi.mocked(api.resetAccountKey).mockRejectedValueOnce(new ApiFailure("confirmation_required"));
    vi.mocked(api.unlockOptions).mockResolvedValue({ challenge: "", allowCredentials: [] });
    vi.mocked(startAuthentication).mockResolvedValue({
      id: "passkey-new",
      clientExtensionResults: {},
    } as unknown as Awaited<ReturnType<typeof startAuthentication>>);
    vi.mocked(api.confirm).mockResolvedValue({ credentialId: "passkey-new", confirmation: "token", expiresAt: "" });
    expect(await recoverWithPasskey()).toBe("done");
    expect(sentReset().token).toBe("token");
    expect(startRegistration).toHaveBeenCalledOnce();
  });

  it("does not hide a refusal that no passkey can confirm away", async () => {
    await signInWithCodes(file);
    vi.mocked(api.resetAccountKey).mockRejectedValue(new ApiFailure("confirmation_required"));
    await expect(recoverWithPassword(PASSWORD)).rejects.toMatchObject({ code: "confirmation_required" });
    expect(recovered.masterKey).toBeDefined();
  });
});
