import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, asc, count, eq, gt, isNull, ne } from "drizzle-orm";

import { AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, later, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import {
  accounts,
  agents,
  ceremonies,
  invitations,
  passkeys,
  recoveryCodes,
  sealedSecrets,
  sealedSigningKeys,
} from "../database/schema.js";
import { ApiError } from "../security/api-error.js";
import { KeyOpeningPolicy } from "../keys/key-opening-policy.js";
import { KeysService, type UnlockMaterial } from "../keys/keys.service.js";
import { type NewSession, SessionsService, type SessionMethod } from "../security/sessions.service.js";
import { hashToken, newId, newToken } from "../tokens.js";
import { CeremoniesService, type Ceremony, type StartedCeremony } from "./ceremonies.service.js";
import { hashRecoveryCode, isRecoveryCodeShaped, newRecoveryCode, RECOVERY_CODE_COUNT } from "./recovery-codes.js";
import { type NewCredential, WebAuthnService } from "./webauthn.service.js";

/** How long an invitation link stays valid. */
export const INVITATION_LIFETIME = 72 * 60 * 60 * 1000;

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface AccountRef {
  readonly id: string;
  readonly name: string;
}

export type { StartedCeremony } from "./ceremonies.service.js";

/**
 * What a removed administrator could open, so that the screen says what to do next (architecture, section 6): the
 * master key cannot be revoked, the platform key is replaced, and each agent whose signing key they held is replaced by
 * a new one.
 */
export interface RemovedAccount {
  readonly heldMasterKey: boolean;
  readonly heldPlatformKey: boolean;
  readonly agents: readonly { readonly id: string; readonly serverName: string }[];
}

/** A session just opened, and the account it signs in. */
export interface OpenedSession {
  readonly account: AccountRef;
  readonly session: NewSession;
}

/** A session opened by a passkey: bound to a browser that remembers the keys, it comes with their sealed forms. */
export interface PasskeySession extends OpenedSession {
  readonly keys: UnlockMaterial | null;
}

/** A session opened by creating an account, with the recovery codes shown once. */
export interface CreatedAccount extends OpenedSession {
  readonly recoveryCodes: string[];
}

export function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Accounts: the first one created with the setup token, the others by invitation; signing in with a passkey or a
 * recovery code. Every outcome that matters goes to the audit log.
 */
@Injectable()
export class AccountsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(WebAuthnService) private readonly webauthn: WebAuthnService,
    @Inject(CeremoniesService) private readonly ceremonies: CeremoniesService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(KeysService) private readonly keys: KeysService,
    @Inject(KeyOpeningPolicy) private readonly keyOpening: KeyOpeningPolicy,
  ) {}

  hasAccounts(): boolean {
    return this.database.select({ id: accounts.id }).from(accounts).limit(1).get() !== undefined;
  }

  setupTokenConfigured(): boolean {
    return this.config.setupToken !== undefined;
  }

  // The first account.

  async startSetup(
    setupToken: string,
    name: string,
    ipAddress: string | undefined,
  ): Promise<StartedCeremony<PublicKeyCredentialCreationOptionsJSON>> {
    if (this.hasAccounts()) {
      throw new ApiError("setup_done");
    }
    if (this.config.setupToken === undefined) {
      throw new ApiError("setup_token_missing");
    }
    if (!sameSecret(setupToken, this.config.setupToken)) {
      this.audit.record("setup_refused", { account: null, ipAddress }, {});
      throw new ApiError("invalid_setup_token");
    }
    return this.startRegistration("setup", { name, existing: [] });
  }

  async finishSetup(
    ceremonyToken: string | undefined,
    response: RegistrationResponseJSON,
    ipAddress: string | undefined,
  ): Promise<CreatedAccount> {
    const { ceremony, credential } = await this.finishRegistration(ceremonyToken, "setup", response);
    return this.database.transaction((tx) => {
      if (tx.select({ id: accounts.id }).from(accounts).limit(1).get() !== undefined) {
        throw new ApiError("setup_done");
      }
      return this.createAccount(tx, ceremony, credential, "setup_token", ipAddress);
    });
  }

  // Invitations.

  createInvitation(by: AccountRef, ipAddress: string | undefined): { token: string; expiresAt: string } {
    const token = newToken();
    const now = this.clock.now();
    const expiresAt = later(now, INVITATION_LIFETIME);
    this.database
      .insert(invitations)
      .values({ id: newId(), tokenHash: hashToken(token), createdBy: by.id, createdAt: now.toISOString(), expiresAt })
      .run();
    this.audit.record("invitation_created", { account: by, ipAddress }, { expiresAt });
    return { token, expiresAt };
  }

  /** Refuses an invitation that no longer opens (unknown, used or expired), before the person types their name. */
  checkInvitation(invitationToken: string): void {
    const invitation = this.database
      .select({ id: invitations.id })
      .from(invitations)
      .where(this.openInvitation(hashToken(invitationToken)))
      .get();
    if (invitation === undefined) {
      throw new ApiError("invalid_invitation");
    }
  }

  async startInvitation(
    invitationToken: string,
    name: string,
  ): Promise<StartedCeremony<PublicKeyCredentialCreationOptionsJSON>> {
    const invitation = this.database
      .select({ id: invitations.id })
      .from(invitations)
      .where(this.openInvitation(hashToken(invitationToken)))
      .get();
    if (invitation === undefined) {
      throw new ApiError("invalid_invitation");
    }
    return this.startRegistration("invitation", { name, existing: [], invitationId: invitation.id });
  }

  async finishInvitation(
    ceremonyToken: string | undefined,
    response: RegistrationResponseJSON,
    ipAddress: string | undefined,
    browserKey?: string,
  ): Promise<CreatedAccount> {
    const { ceremony, credential } = await this.finishRegistration(ceremonyToken, "invitation", response);
    return this.database.transaction((tx) => {
      const accountId = newId();
      const created = this.createAccount(
        tx,
        { ...ceremony, accountId },
        credential,
        "invitation",
        ipAddress,
        browserKey,
      );
      const used = tx
        .update(invitations)
        .set({ usedAt: this.clock.now().toISOString(), usedBy: accountId })
        .where(and(eq(invitations.id, ceremony.invitationId ?? ""), this.openInvitation()))
        .returning({ id: invitations.id })
        .get();
      if (used === undefined) {
        // Thrown inside the transaction: the account is not kept.
        throw new ApiError("invalid_invitation");
      }
      return created;
    });
  }

  // Signing in and out.

  /**
   * The options of a sign-in. At the simple level (docs/adr/0054), they ask the passkey for its PRF output too, which
   * opens the keys in the browser with the same gesture, and never reaches the server.
   */
  async startSignIn(): Promise<StartedCeremony<PublicKeyCredentialRequestOptionsJSON>> {
    const options = await this.webauthn.authenticationOptions();
    const opensKeys = this.keyOpening.current().level === "simple";
    return {
      options: opensKeys ? { ...options, extensions: { ...options.extensions, prf: {} } } : options,
      ceremonyToken: this.ceremonies.start("sign_in", options.challenge),
    };
  }

  /**
   * Signs in with a passkey. A browser that gives its public key is bound to the session at the simple level, and
   * receives the sealed forms of the keys, as after an unlock: the same passkey has just confirmed.
   */
  async finishSignIn(
    ceremonyToken: string | undefined,
    response: AuthenticationResponseJSON,
    ipAddress: string | undefined,
    browserKey?: string,
  ): Promise<PasskeySession> {
    const ceremony = this.ceremonies.take(ceremonyToken, "sign_in");
    if (ceremony === undefined) {
      throw new ApiError("ceremony_expired");
    }
    const found = this.database
      .select({ passkey: passkeys, account: accounts })
      .from(passkeys)
      .innerJoin(accounts, eq(accounts.id, passkeys.accountId))
      .where(eq(passkeys.id, response.id))
      .get();
    const claimedHandle = response.response.userHandle;
    if (found === undefined || (claimedHandle !== undefined && claimedHandle !== found.account.userHandle)) {
      this.audit.record("sign_in_failed", { account: null, ipAddress }, { method: "passkey" });
      throw new ApiError("unknown_passkey");
    }
    const account = { id: found.account.id, name: found.account.name };
    const counter = await this.webauthn.verifyAuthentication(response, ceremony.challenge, {
      id: found.passkey.id,
      publicKey: new Uint8Array(found.passkey.publicKey),
      counter: found.passkey.counter,
      transports: found.passkey.transports,
    });
    if (counter === undefined) {
      this.audit.record("sign_in_failed", { account, ipAddress }, { method: "passkey" });
      throw new ApiError("passkey_refused");
    }
    this.database
      .update(passkeys)
      .set({ counter, lastUsedAt: this.clock.now().toISOString() })
      .where(eq(passkeys.id, found.passkey.id))
      .run();
    this.audit.record("signed_in", { account, ipAddress }, { method: "passkey" });
    const opened = this.openSession(account, "passkey", browserKey);
    const remembered = opened.session.vaultHalf !== null;
    return {
      ...opened,
      keys: remembered ? this.keys.materialAfterSignIn({ account, ipAddress }, found.passkey.id) : null,
    };
  }

  signInWithRecoveryCode(code: string, ipAddress: string | undefined): OpenedSession {
    const now = this.clock.now().toISOString();
    const used = isRecoveryCodeShaped(code)
      ? this.database
          .update(recoveryCodes)
          .set({ usedAt: now })
          .where(and(eq(recoveryCodes.codeHash, hashRecoveryCode(code)), isNull(recoveryCodes.usedAt)))
          .returning({ accountId: recoveryCodes.accountId })
          .get()
      : undefined;
    const account =
      used === undefined
        ? undefined
        : this.database
            .select({ id: accounts.id, name: accounts.name })
            .from(accounts)
            .where(eq(accounts.id, used.accountId))
            .get();
    if (account === undefined) {
      this.audit.record("sign_in_failed", { account: null, ipAddress }, { method: "recovery_code" });
      throw new ApiError("invalid_recovery_code");
    }
    const recoveryCodesLeft = this.recoveryCodesLeft(account.id);
    this.sessions.closeOthers(account.id);
    this.audit.record("signed_in", { account, ipAddress }, { method: "recovery_code", recoveryCodesLeft });
    return this.openSession(account, "recovery_code");
  }

  signOut(account: AccountRef, sessionToken: string, ipAddress: string | undefined): void {
    this.sessions.close(sessionToken);
    this.audit.record("signed_out", { account, ipAddress }, {});
  }

  // The signed-in account.

  details(accountId: string): {
    passkeys: { id: string; transports: string[]; createdAt: string; lastUsedAt: string | null }[];
    recoveryCodesLeft: number;
  } {
    const rows = this.database
      .select({
        id: passkeys.id,
        transports: passkeys.transports,
        createdAt: passkeys.createdAt,
        lastUsedAt: passkeys.lastUsedAt,
      })
      .from(passkeys)
      .where(eq(passkeys.accountId, accountId))
      .orderBy(asc(passkeys.createdAt))
      .all();
    return { passkeys: rows, recoveryCodesLeft: this.recoveryCodesLeft(accountId) };
  }

  list(): { id: string; name: string; createdAt: string }[] {
    return this.database
      .select({ id: accounts.id, name: accounts.name, createdAt: accounts.createdAt })
      .from(accounts)
      .orderBy(asc(accounts.createdAt))
      .all();
  }

  /**
   * Removes another administrator's account, when they leave (architecture, section 6). Its passkeys, recovery
   * codes, sessions, account key and every sealed copy go with it, and so do the invitations it made and has not seen
   * used; the audit log keeps its name. Refused for one's own account, for a name typed otherwise, and for the last
   * administrator. Says what the account could open.
   */
  removeAccount(by: AccountRef, accountId: string, typedName: string, ipAddress: string | undefined): RemovedAccount {
    const { removed } = this.database.transaction((tx) => {
      const row = tx
        .select({ id: accounts.id, name: accounts.name })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .get();
      if (row === undefined) {
        throw new ApiError("account_not_found");
      }
      if (row.id === by.id) {
        throw new ApiError("own_account");
      }
      if (typedName.trim() !== row.name) {
        throw new ApiError("name_mismatch");
      }
      // Reached when two administrators remove each other at once: the second removal finds the other one alone.
      if ((tx.select({ total: count() }).from(accounts).get()?.total ?? 0) <= 1) {
        throw new ApiError("last_administrator");
      }
      const secrets = tx
        .select({ secret: sealedSecrets.secret })
        .from(sealedSecrets)
        .where(eq(sealedSecrets.accountId, accountId))
        .all()
        .map((one) => one.secret);
      const signingKeys = tx
        .select({ id: agents.id, serverName: agents.serverName })
        .from(sealedSigningKeys)
        .innerJoin(agents, eq(agents.id, sealedSigningKeys.agentId))
        .where(and(eq(sealedSigningKeys.accountId, accountId), ne(agents.state, "retired")))
        .orderBy(asc(agents.serverName))
        .all();
      tx.delete(invitations)
        .where(and(eq(invitations.createdBy, accountId), isNull(invitations.usedAt)))
        .run();
      tx.delete(ceremonies).where(eq(ceremonies.accountId, accountId)).run();
      tx.delete(accounts).where(eq(accounts.id, accountId)).run();
      // In the same transaction: an account is never removed without its line in the audit log.
      this.audit.record(
        "account_removed",
        { account: by, ipAddress },
        { removedAccountId: accountId, removedAccountName: row.name },
      );
      return {
        name: row.name,
        removed: {
          heldMasterKey: secrets.includes("master_key"),
          heldPlatformKey: secrets.includes("platform_key"),
          agents: signingKeys,
        },
      };
    });
    // Its sessions went with it; the keys handed over for them go too.
    this.sessions.closeOthers(accountId);
    return removed;
  }

  async startAddPasskey(account: AccountRef): Promise<StartedCeremony<PublicKeyCredentialCreationOptionsJSON>> {
    const row = this.database
      .select({ userHandle: accounts.userHandle })
      .from(accounts)
      .where(eq(accounts.id, account.id))
      .get();
    if (row === undefined) {
      throw new ApiError("not_signed_in");
    }
    const existing = this.database
      .select({ id: passkeys.id, transports: passkeys.transports })
      .from(passkeys)
      .where(eq(passkeys.accountId, account.id))
      .all();
    return this.startRegistration("passkey", {
      name: account.name,
      existing,
      accountId: account.id,
      userHandle: row.userHandle,
    });
  }

  /** Registers one more passkey for the account, and closes its other sessions. */
  async finishAddPasskey(
    account: AccountRef,
    sessionToken: string,
    ceremonyToken: string | undefined,
    response: RegistrationResponseJSON,
    ipAddress: string | undefined,
  ): Promise<void> {
    const { ceremony, credential } = await this.finishRegistration(ceremonyToken, "passkey", response);
    if (ceremony.accountId !== account.id) {
      throw new ApiError("ceremony_expired");
    }
    this.insertPasskey(this.database, account.id, credential);
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("passkey_added", { account, ipAddress }, {});
  }

  /**
   * Removes a passkey of the account, with the copy of the account key it unlocked, and closes the other sessions,
   * which it may have opened. Refused for the last passkey, and for the last way to unlock the account key.
   */
  removePasskey(account: AccountRef, sessionToken: string, passkeyId: string, ipAddress: string | undefined): void {
    this.database.transaction((tx) => {
      const own = tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .where(eq(passkeys.accountId, account.id))
        .all()
        .map((row) => row.id);
      if (!own.includes(passkeyId)) {
        throw new ApiError("passkey_not_found");
      }
      if (own.length === 1) {
        throw new ApiError("last_passkey");
      }
      if (this.keys.isLastUnlockMethod(account.id, passkeyId)) {
        throw new ApiError("last_unlock_method");
      }
      tx.delete(passkeys).where(eq(passkeys.id, passkeyId)).run();
    });
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("passkey_removed", { account, ipAddress }, {});
  }

  /** Replaces every recovery code of the account, and closes its other sessions. */
  replaceRecoveryCodes(account: AccountRef, sessionToken: string, ipAddress: string | undefined): string[] {
    const codes = this.database.transaction((tx) => {
      tx.delete(recoveryCodes).where(eq(recoveryCodes.accountId, account.id)).run();
      return this.insertRecoveryCodes(tx, account.id);
    });
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("recovery_codes_replaced", { account, ipAddress }, {});
    return codes;
  }

  // Shared steps.

  private async startRegistration(
    kind: "setup" | "invitation" | "passkey",
    user: {
      readonly name: string;
      readonly existing: readonly { readonly id: string; readonly transports: string[] }[];
      readonly accountId?: string;
      readonly userHandle?: string;
      readonly invitationId?: string;
    },
  ): Promise<StartedCeremony<PublicKeyCredentialCreationOptionsJSON>> {
    const userHandle = user.userHandle ?? randomBytes(32).toString("base64url");
    const options = await this.webauthn.registrationOptions({ userHandle, name: user.name, existing: user.existing });
    const ceremonyToken = this.ceremonies.start(kind, options.challenge, {
      accountId: user.accountId ?? null,
      accountName: user.name,
      userHandle,
      invitationId: user.invitationId ?? null,
    });
    return { options, ceremonyToken };
  }

  private async finishRegistration(
    ceremonyToken: string | undefined,
    kind: "setup" | "invitation" | "passkey",
    response: RegistrationResponseJSON,
  ): Promise<{ ceremony: Ceremony; credential: NewCredential }> {
    const ceremony = this.ceremonies.take(ceremonyToken, kind);
    if (ceremony === undefined) {
      throw new ApiError("ceremony_expired");
    }
    const credential = await this.webauthn.verifyRegistration(response, ceremony.challenge);
    if (credential === undefined) {
      throw new ApiError("passkey_refused");
    }
    return { ceremony, credential };
  }

  private createAccount(
    tx: Transaction,
    ceremony: Ceremony,
    credential: NewCredential,
    via: "setup_token" | "invitation",
    ipAddress: string | undefined,
    browserKey?: string,
  ): CreatedAccount {
    const account = { id: ceremony.accountId ?? newId(), name: ceremony.accountName ?? "" };
    tx.insert(accounts)
      .values({
        id: account.id,
        name: account.name,
        role: "administrator",
        userHandle: ceremony.userHandle ?? "",
        createdAt: this.clock.now().toISOString(),
      })
      .run();
    this.insertPasskey(tx, account.id, credential);
    const recoveryCodes = this.insertRecoveryCodes(tx, account.id);
    this.audit.record("account_created", { account, ipAddress }, { via });
    return { ...this.openSession(account, "registration", browserKey), recoveryCodes };
  }

  private insertPasskey(tx: Transaction | Database, accountId: string, credential: NewCredential): void {
    // A credential already registered, to this account or another: an authenticator that answers with a known ID,
    // or a forged answer. Checked here, without yielding before the insert, rather than left to the primary key.
    if (tx.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.id, credential.id)).get() !== undefined) {
      throw new ApiError("passkey_refused");
    }
    tx.insert(passkeys)
      .values({
        id: credential.id,
        accountId,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports,
        createdAt: this.clock.now().toISOString(),
      })
      .run();
  }

  private insertRecoveryCodes(tx: Transaction, accountId: string): string[] {
    const createdAt = this.clock.now().toISOString();
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    tx.insert(recoveryCodes)
      .values(codes.map((code) => ({ codeHash: hashRecoveryCode(code), accountId, createdAt })))
      .run();
    return codes;
  }

  private recoveryCodesLeft(accountId: string): number {
    const row = this.database
      .select({ left: count() })
      .from(recoveryCodes)
      .where(and(eq(recoveryCodes.accountId, accountId), isNull(recoveryCodes.usedAt)))
      .get();
    return row?.left ?? 0;
  }

  private openInvitation(tokenHash?: string) {
    const open = and(isNull(invitations.usedAt), gt(invitations.expiresAt, this.clock.now().toISOString()));
    return tokenHash === undefined ? open : and(eq(invitations.tokenHash, tokenHash), open);
  }

  private openSession(account: AccountRef, method: SessionMethod, browserKey?: string): OpenedSession {
    this.sessions.prune();
    return { account, session: this.sessions.open(account.id, method, browserKey) };
  }
}
