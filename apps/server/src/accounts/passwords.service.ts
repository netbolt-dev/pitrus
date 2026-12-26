import { createHmac } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import {
  parseVerifyingKey,
  PASSWORD_COST_LIMITS,
  PASSWORD_COSTS,
  passwordMessage,
  type PasswordUse,
  SigningKey,
  verifySignature,
} from "@pitrus/core";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { accounts, passwords, totpSecrets } from "../database/schema.js";
import { InstallationIdentity } from "../keys/installation-identity.js";
import type { SealedCopy } from "../keys/sealed-forms.js";
import { ApiError } from "../security/api-error.js";
import type { ConfirmedBy } from "../security/request.js";
import { newToken } from "../tokens.js";
import { CeremoniesService, type StartedCeremony } from "./ceremonies.service.js";
import { PasswordAttempts } from "./password-attempts.js";
import { matchingStep } from "./totp.js";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const cost = (name: keyof typeof PASSWORD_COSTS) =>
  z.number().int().min(PASSWORD_COSTS[name]).max(PASSWORD_COST_LIMITS[name]);

/** What the server keeps of a password: the salt and the costs of Argon2id, and the key that checks its answers. */
export const newPassword = z.strictObject({
  // 16 random bytes.
  salt: z
    .string()
    .length(22)
    .regex(/^[A-Za-z0-9_-]+$/u),
  t: cost("t"),
  m: cost("m"),
  p: cost("p"),
  verifyingKey: z.string().min(1).max(200),
});
export type NewPassword = z.infer<typeof newPassword>;

/** A code of six digits, as an application shows it. */
export const totpCodeText = z.string().regex(/^\d{6}$/u);

/** The answer of the password key to a challenge. */
export const passwordSignature = z
  .string()
  .length(86)
  .regex(/^[A-Za-z0-9_-]+$/u);

/** What the browser needs to answer: how to derive its keys from the password, and what to sign. */
export interface PasswordOptions {
  readonly kdf: {
    readonly name: "argon2id";
    readonly salt: string;
    readonly t: number;
    readonly m: number;
    readonly p: number;
  };
  readonly installationId: string;
  readonly challenge: string;
}

/** A name as a sign-in compares it: the same characters typed on any device, in any case, give the same name. */
export function comparedName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

/**
 * The passwords and the TOTP secrets of the accounts (docs/adr/0057). The server never sees a password: it gives the
 * salt, and checks a signature that only the key derived from the password makes. A name it does not know, or whose
 * account has no password, gets answers that look the same and cost the same work.
 */
@Injectable()
export class PasswordsService {
  /** Stands for the key of a name without a password: nobody holds its private half. */
  readonly #nobody = SigningKey.generate().verifyingKey;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(InstallationIdentity) private readonly identity: InstallationIdentity,
    @Inject(CeremoniesService) private readonly ceremonies: CeremoniesService,
    @Inject(PasswordAttempts) private readonly attempts: PasswordAttempts,
  ) {}

  /** What to answer with, for a name: that of an account or not. */
  options(name: string): PasswordOptions {
    const compared = comparedName(name);
    const invented = createHmac("sha256", this.identity.nameSecret())
      .update(`pitrus unknown name v1\n${compared}`, "utf8")
      .digest()
      .subarray(0, 16)
      .toString("base64url");
    const known = this.database.select().from(passwords).where(eq(passwords.comparedName, compared)).get();
    const { salt, t, m, p } = known ?? { salt: invented, ...PASSWORD_COSTS };
    return {
      kdf: { name: "argon2id", salt, t, m, p },
      installationId: this.identity.id(),
      challenge: newToken(),
    };
  }

  /** The account of a name whose password key signed the challenge; undefined for anything else. */
  verify(
    name: string,
    use: PasswordUse,
    challenge: string,
    signature: string,
  ): { readonly id: string; readonly name: string } | undefined {
    const known = this.database
      .select({ id: accounts.id, name: accounts.name, verifyingKey: passwords.verifyingKey })
      .from(passwords)
      .innerJoin(accounts, eq(accounts.id, passwords.accountId))
      .where(eq(passwords.comparedName, comparedName(name)))
      .get();
    const message = passwordMessage({
      use,
      origin: this.config.origin,
      installationId: this.identity.id(),
      challenge,
    });
    const key = known === undefined ? this.#nobody : parseVerifyingKey(known.verifyingKey);
    const signed = verifySignature(key, message, Buffer.from(signature, "base64url"));
    return signed && known !== undefined ? { id: known.id, name: known.name } : undefined;
  }

  /** The password of an account as the screens show it: whether it has one, and whether a code follows it. */
  of(accountId: string): { readonly comparedName: string; readonly totp: boolean; readonly since: string } | undefined {
    const row = this.database
      .select({ comparedName: passwords.comparedName, totp: totpSecrets.accountId, since: passwords.createdAt })
      .from(passwords)
      .leftJoin(totpSecrets, eq(totpSecrets.accountId, passwords.accountId))
      .where(eq(passwords.accountId, accountId))
      .get();
    return row === undefined ? undefined : { ...row, totp: row.totp !== null };
  }

  // Confirming with the password (docs/adr/0057), wherever a passkey does.

  /** What the browser of a signed-in administrator answers with their password, and whether a code goes with it. */
  startConfirmation(account: { readonly id: string }): StartedCeremony<PasswordOptions & { readonly totp: boolean }> {
    const own = this.required(account.id);
    this.attempts.check(own.comparedName);
    const options = this.options(own.comparedName);
    const ceremonyToken = this.ceremonies.start("unlock_password", options.challenge, { accountId: account.id });
    return { options: { ...options, totp: own.totp }, ceremonyToken };
  }

  /**
   * Checks the password, and the code of an account that has a TOTP, given together. A refusal uses the ceremony up,
   * and counts with the sign-ins of this name; a success clears nothing.
   */
  confirm(
    account: { readonly id: string },
    ceremonyToken: string | undefined,
    answer: { readonly signature: string; readonly code?: string | undefined },
  ): ConfirmedBy {
    const ceremony = this.ceremonies.take(ceremonyToken, "unlock_password");
    if (ceremony?.accountId !== account.id) {
      throw new ApiError("ceremony_expired");
    }
    const { comparedName: name, totp } = this.required(account.id);
    this.attempts.check(name);
    if (this.verify(name, "confirmation", ceremony.challenge, answer.signature)?.id !== account.id) {
      this.attempts.fail(name);
      throw new ApiError("password_refused");
    }
    if (!totp) {
      return "password";
    }
    const refused = answer.code === undefined ? "totp_refused" : this.refusedCode(account.id, answer.code);
    if (refused !== undefined) {
      this.attempts.fail(name);
      throw new ApiError(refused);
    }
    return "password_totp";
  }

  private required(accountId: string): { readonly comparedName: string; readonly totp: boolean } {
    const own = this.of(accountId);
    if (own === undefined) {
      throw new ApiError("password_missing");
    }
    return own;
  }

  /** Whether another account signs in with this name: a password needs a name of its own. */
  nameTaken(tx: Transaction | Database, name: string, accountId?: string): boolean {
    const holder = tx
      .select({ accountId: passwords.accountId })
      .from(passwords)
      .where(eq(passwords.comparedName, comparedName(name)))
      .get();
    return holder !== undefined && holder.accountId !== accountId;
  }

  /**
   * Sets the password of an account, or replaces it; its TOTP stays as it is. The copy of the account key it opens comes
   * with it, sealed with the same salt and costs: one run of Argon2id gives both keys.
   */
  set(
    tx: Transaction,
    account: { readonly id: string; readonly name: string },
    password: NewPassword,
    { kdf }: SealedCopy,
  ): void {
    if (
      kdf.name !== "argon2id" ||
      kdf.salt !== password.salt ||
      kdf.t !== password.t ||
      kdf.m !== password.m ||
      kdf.p !== password.p
    ) {
      throw new ApiError("invalid_request");
    }
    try {
      parseVerifyingKey(password.verifyingKey);
    } catch {
      throw new ApiError("invalid_request");
    }
    if (this.nameTaken(tx, account.name, account.id)) {
      throw new ApiError("name_taken");
    }
    const values = { ...password, comparedName: comparedName(account.name), createdAt: this.clock.now().toISOString() };
    tx.insert(passwords)
      .values({ accountId: account.id, ...values })
      .onConflictDoUpdate({ target: passwords.accountId, set: values })
      .run();
  }

  // The TOTP.

  /** Keeps a TOTP secret, once a code proves that the person's application holds it: that code serves no more. */
  setTotp(tx: Transaction, accountId: string, secret: string, code: string): void {
    const step = matchingStep(secret, code, this.clock.now(), 0);
    if (typeof step !== "number") {
      throw new ApiError("totp_refused");
    }
    const values = { secret, lastStep: step, createdAt: this.clock.now().toISOString() };
    tx.insert(totpSecrets)
      .values({ accountId, ...values })
      .onConflictDoUpdate({ target: totpSecrets.accountId, set: values })
      .run();
  }

  /** Forgets the TOTP of an account: its password then signs in alone. */
  removeTotp(accountId: string, tx: Transaction | Database = this.database): void {
    tx.delete(totpSecrets).where(eq(totpSecrets.accountId, accountId)).run();
  }

  /**
   * Uses up a code that is right and new for this account, or says why it is refused: a code accepted never is again,
   * nor an earlier one.
   */
  refusedCode(accountId: string, code: string): "totp_refused" | "totp_used" | undefined {
    return this.database.transaction((tx) => {
      const own = tx.select().from(totpSecrets).where(eq(totpSecrets.accountId, accountId)).get();
      const step = own === undefined ? undefined : matchingStep(own.secret, code, this.clock.now(), own.lastStep);
      if (typeof step !== "number") {
        return step === "used" ? "totp_used" : "totp_refused";
      }
      tx.update(totpSecrets).set({ lastStep: step }).where(eq(totpSecrets.accountId, accountId)).run();
      return undefined;
    });
  }
}
