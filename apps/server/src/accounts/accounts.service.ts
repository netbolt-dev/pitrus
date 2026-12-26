import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, asc, count, eq, gt, inArray, isNull, ne } from "drizzle-orm";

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
  passwords,
  recoveryCodes,
  sealedSecrets,
  sealedSigningKeys,
} from "../database/schema.js";
import { ApiError } from "../security/api-error.js";
import { KeyOpeningPolicy } from "../keys/key-opening-policy.js";
import { type AccountKeyReset, KeysService, type UnlockMaterial } from "../keys/keys.service.js";
import type { SealedCopy } from "../keys/sealed-forms.js";
import type { SignedInRequest } from "../security/request.js";
import { type NewSession, SessionsService, type SessionMethod } from "../security/sessions.service.js";
import { hashToken, newId, newToken } from "../tokens.js";
import { CeremoniesService, type Ceremony, type StartedCeremony } from "./ceremonies.service.js";
import type { Device } from "./device.js";
import { PasswordAttempts } from "./password-attempts.js";
import { comparedName, type NewPassword, type PasswordOptions, PasswordsService } from "./passwords.service.js";
import { hashRecoveryCode, isRecoveryCodeShaped, newRecoveryCode, RECOVERY_CODE_COUNT } from "./recovery-codes.js";
import { newTotpSecret, totpAddress } from "./totp.js";
import { type NewCredential, WebAuthnService } from "./webauthn.service.js";

/** How long an invitation link stays valid. */
export const INVITATION_LIFETIME = 72 * 60 * 60 * 1000;

/** How long a person has to choose a password, and to install an application that shows TOTP codes. */
export const PASSWORD_SETUP_LIFETIME = 60 * 60 * 1000;

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface AccountRef {
  readonly id: string;
  readonly name: string;
}

export type { StartedCeremony } from "./ceremonies.service.js";

/** A passkey being added to an account, on the kind of device named, with the copy of the account key it opens. */
interface NewPasskey {
  readonly credential: RegistrationResponseJSON;
  readonly sealed?: SealedCopy | undefined;
  readonly device?: Device | undefined;
}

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

/** A session opened by a sign-in: bound to a browser that remembers the keys, it comes with their sealed forms. */
export interface SignedInSession extends OpenedSession {
  readonly keys: UnlockMaterial | null;
}

/** A TOTP secret, shown once: as text, and as the address an application reads in a QR code. */
export interface NewTotp {
  readonly secret: string;
  readonly address: string;
}

/** The ways an account signs in: its protection is that of the weakest (docs/adr/0057). */
export interface WaysIn {
  readonly passkeys: number;
  readonly password: boolean;
  readonly totp: boolean;
}

/** What an account created with a password starts from: what its key is sealed for, and its TOTP secret, shown once. */
export interface PasswordSetup {
  readonly accountId: string;
  readonly installationId: string;
  readonly totp: NewTotp | null;
}

/**
 * An account created with a password (docs/adr/0057): the password, its code when the choice asks for one, and the
 * account key in one request, so that none exists with half of its protection.
 */
export interface NewPasswordAccount {
  readonly password: NewPassword;
  readonly accountKey: { readonly publicKey: string; readonly sealed: SealedCopy };
  readonly code?: string | undefined;
  readonly browserKey?: string | undefined;
}

/** After the password of an account that has a TOTP: the code is still to come. */
export interface CodeAwaited {
  readonly ceremonyToken: string;
}

export function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Accounts: the first one created with the setup token, the others by invitation; signing in with a passkey, a password
 * or a recovery code. Every outcome that matters goes to the audit log.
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
    @Inject(PasswordsService) private readonly passwords: PasswordsService,
    @Inject(PasswordAttempts) private readonly attempts: PasswordAttempts,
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
    this.checkSetupToken(setupToken, ipAddress);
    return this.startRegistration("setup", { name, existing: [] });
  }

  private checkSetupToken(setupToken: string, ipAddress: string | undefined): void {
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
  }

  async finishSetup(
    ceremonyToken: string | undefined,
    response: RegistrationResponseJSON,
    ipAddress: string | undefined,
    browserKey?: string,
    device?: Device,
  ): Promise<OpenedSession> {
    const { ceremony, credential } = await this.finishRegistration(ceremonyToken, "setup", response);
    return this.database.transaction((tx) => {
      this.startInstallation(tx);
      const { accountName, userHandle } = ceremony;
      const account = this.insertAccount(tx, { id: newId(), name: accountName ?? "", userHandle: userHandle ?? "" });
      this.insertPasskey(tx, account.id, credential, device);
      return this.openCreated(account, "setup_token", ipAddress, browserKey);
    });
  }

  /** What goes with the first account: there is no other, and Pitrus starts at the simple level (docs/adr/0057). */
  private startInstallation(tx: Transaction): void {
    if (tx.select({ id: accounts.id }).from(accounts).limit(1).get() !== undefined) {
      throw new ApiError("setup_done");
    }
    this.keyOpening.start(tx, this.clock.now());
  }

  /** The first account, with a password (docs/adr/0057). */
  startPasswordSetup(
    setupToken: string,
    name: string,
    totp: boolean,
    ipAddress: string | undefined,
  ): StartedCeremony<PasswordSetup> {
    this.checkSetupToken(setupToken, ipAddress);
    return this.startPassword("setup_password", { name, totp });
  }

  finishPasswordSetup(
    ceremonyToken: string | undefined,
    input: NewPasswordAccount,
    ipAddress: string | undefined,
  ): OpenedSession {
    return this.finishPassword(ceremonyToken, "setup_password", input, (tx, account) => {
      this.startInstallation(tx);
      return this.insertWithPassword(tx, account, input, "setup_token", ipAddress);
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
  checkInvitation(invitationToken: string): string {
    const invitation = this.database
      .select({ id: invitations.id })
      .from(invitations)
      .where(this.openInvitation(hashToken(invitationToken)))
      .get();
    if (invitation === undefined) {
      throw new ApiError("invalid_invitation");
    }
    return invitation.id;
  }

  async startInvitation(
    invitationToken: string,
    name: string,
  ): Promise<StartedCeremony<PublicKeyCredentialCreationOptionsJSON>> {
    const invitationId = this.checkInvitation(invitationToken);
    return this.startRegistration("invitation", { name, existing: [], invitationId });
  }

  async finishInvitation(
    ceremonyToken: string | undefined,
    response: RegistrationResponseJSON,
    ipAddress: string | undefined,
    browserKey?: string,
    device?: Device,
  ): Promise<OpenedSession> {
    const { ceremony, credential } = await this.finishRegistration(ceremonyToken, "invitation", response);
    return this.database.transaction((tx) => {
      const { accountName, userHandle } = ceremony;
      const account = this.insertAccount(tx, { id: newId(), name: accountName ?? "", userHandle: userHandle ?? "" });
      this.insertPasskey(tx, account.id, credential, device);
      this.useInvitation(tx, ceremony.invitationId, account.id);
      return this.openCreated(account, "invitation", ipAddress, browserKey);
    });
  }

  /** Uses an invitation up. Thrown inside the transaction, a refusal keeps nothing of the account. */
  private useInvitation(tx: Transaction, invitationId: string | null, accountId: string): void {
    const used = tx
      .update(invitations)
      .set({ usedAt: this.clock.now().toISOString(), usedBy: accountId })
      .where(and(eq(invitations.id, invitationId ?? ""), this.openInvitation()))
      .returning({ id: invitations.id })
      .get();
    if (used === undefined) {
      throw new ApiError("invalid_invitation");
    }
  }

  /** An invited administrator's account, with a password (docs/adr/0057). */
  startPasswordInvitation(invitationToken: string, name: string, totp: boolean): StartedCeremony<PasswordSetup> {
    const invitationId = this.checkInvitation(invitationToken);
    return this.startPassword("invitation_password", { name, totp, invitationId });
  }

  finishPasswordInvitation(
    ceremonyToken: string | undefined,
    input: NewPasswordAccount,
    ipAddress: string | undefined,
  ): OpenedSession {
    return this.finishPassword(ceremonyToken, "invitation_password", input, (tx, account, invitationId) => {
      const created = this.insertWithPassword(tx, account, input, "invitation", ipAddress);
      this.useInvitation(tx, invitationId, account.id);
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
  ): Promise<SignedInSession> {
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
    return this.openWithKeys(account, "passkey", ipAddress, browserKey, found.passkey.id);
  }

  /** Opens a session, with the sealed forms of the keys when it is bound to a browser that remembers them. */
  private openWithKeys(
    account: AccountRef,
    method: "passkey" | "password",
    ipAddress: string | undefined,
    browserKey: string | undefined,
    credentialId: string | null,
  ): SignedInSession {
    const opened = this.openSession(account, method, browserKey);
    const remembered = opened.session.vaultHalf !== null;
    return { ...opened, keys: remembered ? this.keys.materialAfterSignIn({ account, ipAddress }, credentialId) : null };
  }

  /**
   * What the browser answers to sign in with a name and a password (docs/adr/0057): the same for a name that has no
   * account. The name is held back after several failures, whoever made them.
   */
  startPasswordSignIn(name: string): StartedCeremony<PasswordOptions> {
    const compared = comparedName(name);
    this.attempts.check(compared);
    const options = this.passwords.options(compared);
    const ceremonyToken = this.ceremonies.start("password_sign_in", options.challenge, { accountName: compared });
    return { options, ceremonyToken };
  }

  /** Signs in once the password key answered, or asks for the TOTP code of an account that has one. */
  finishPasswordSignIn(
    ceremonyToken: string | undefined,
    signature: string,
    ipAddress: string | undefined,
    browserKey?: string,
  ): SignedInSession | CodeAwaited {
    const ceremony = this.ceremonies.take(ceremonyToken, "password_sign_in");
    if (ceremony?.accountName == null) {
      throw new ApiError("ceremony_expired");
    }
    const name = ceremony.accountName;
    this.attempts.check(name);
    const account = this.passwords.verify(name, "sign-in", ceremony.challenge, signature);
    if (account === undefined) {
      this.attempts.fail(name);
      this.audit.record("sign_in_failed", { account: this.accountNamed(name), ipAddress }, { method: "password" });
      throw new ApiError("password_refused");
    }
    if (this.passwords.of(account.id)?.totp === true) {
      const data = { accountId: account.id, accountName: name };
      return { ceremonyToken: this.ceremonies.start("totp_sign_in", newToken(), data) };
    }
    this.attempts.clear(name);
    this.audit.record("signed_in", { account, ipAddress }, { method: "password" });
    return this.openWithKeys(account, "password", ipAddress, browserKey, null);
  }

  /** Ends a sign-in with the TOTP code, after the password: a code typed wrong is typed again, without the password. */
  finishTotpSignIn(
    ceremonyToken: string | undefined,
    code: string,
    ipAddress: string | undefined,
    browserKey?: string,
  ): SignedInSession {
    const ceremony = this.ceremonies.peek(ceremonyToken, "totp_sign_in");
    const account = this.accountById(ceremony?.accountId ?? "");
    if (ceremony?.accountName == null || account === undefined) {
      throw new ApiError("ceremony_expired");
    }
    const name = ceremony.accountName;
    this.attempts.check(name);
    const refused = this.passwords.refusedCode(account.id, code);
    if (refused !== undefined) {
      this.attempts.fail(name);
      this.audit.record("sign_in_failed", { account, ipAddress }, { method: "password_totp" });
      throw new ApiError(refused);
    }
    this.ceremonies.take(ceremonyToken, "totp_sign_in");
    this.attempts.clear(name);
    this.audit.record("signed_in", { account, ipAddress }, { method: "password_totp" });
    return this.openWithKeys(account, "password", ipAddress, browserKey, null);
  }

  private accountById(id: string): AccountRef | undefined {
    return this.database
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(eq(accounts.id, id))
      .get();
  }

  /** The account a refused sign-in named, for the audit log. */
  private accountNamed(name: string): AccountRef | null {
    return (
      this.database
        .select({ id: accounts.id, name: accounts.name })
        .from(passwords)
        .innerJoin(accounts, eq(accounts.id, passwords.accountId))
        .where(eq(passwords.comparedName, name))
        .get() ?? null
    );
  }

  /** Signs in with the first code still valid of those given, a rescue file holding several, and uses up that one alone. */
  signInWithRecoveryCode(codes: readonly string[], ipAddress: string | undefined): OpenedSession {
    const now = this.clock.now().toISOString();
    const hashes = codes.filter(isRecoveryCodeShaped).map(hashRecoveryCode);
    const account = this.database.transaction((tx) => {
      const valid = tx
        .select({ hash: recoveryCodes.codeHash, id: accounts.id, name: accounts.name })
        .from(recoveryCodes)
        .innerJoin(accounts, eq(accounts.id, recoveryCodes.accountId))
        .where(and(inArray(recoveryCodes.codeHash, hashes), isNull(recoveryCodes.usedAt)))
        .all();
      const first = hashes.map((hash) => valid.find((row) => row.hash === hash)).find((row) => row !== undefined);
      if (first === undefined) return undefined;
      tx.update(recoveryCodes).set({ usedAt: now }).where(eq(recoveryCodes.codeHash, first.hash)).run();
      return { id: first.id, name: first.name };
    });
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

  /** The ways an account signs in, and confirms (docs/adr/0057): how many passkeys, and a password with its TOTP. */
  waysIn(accountId: string): WaysIn {
    const own = this.passwords.of(accountId);
    const total = this.database
      .select({ total: count() })
      .from(passkeys)
      .where(eq(passkeys.accountId, accountId))
      .get()?.total;
    return { passkeys: total ?? 0, password: own !== undefined, totp: own?.totp ?? false };
  }

  details(accountId: string): {
    waysIn: WaysIn;
    passkeys: {
      id: string;
      transports: string[];
      createdAt: string;
      lastUsedAt: string | null;
      device: Device | null;
    }[];
    passwordSince: string | null;
    recoveryCodesLeft: number;
  } {
    const rows = this.database
      .select({
        id: passkeys.id,
        transports: passkeys.transports,
        createdAt: passkeys.createdAt,
        lastUsedAt: passkeys.lastUsedAt,
        device: passkeys.device,
      })
      .from(passkeys)
      .where(eq(passkeys.accountId, accountId))
      .orderBy(asc(passkeys.createdAt))
      .all();
    return {
      waysIn: this.waysIn(accountId),
      passkeys: rows,
      passwordSince: this.passwords.of(accountId)?.since ?? null,
      recoveryCodesLeft: this.recoveryCodesLeft(accountId),
    };
  }

  list(): { id: string; name: string; createdAt: string; waysIn: WaysIn }[] {
    return this.database
      .select({ id: accounts.id, name: accounts.name, createdAt: accounts.createdAt })
      .from(accounts)
      .orderBy(asc(accounts.createdAt))
      .all()
      .map((row) => ({ ...row, waysIn: this.waysIn(row.id) }));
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

  /**
   * Registers one more passkey for the account, and closes its other sessions. With `sealed`, the copy of the account
   * key it opens comes along: one confirmation for both (docs/adr/0057).
   */
  async finishAddPasskey(
    account: AccountRef,
    sessionToken: string,
    ceremonyToken: string | undefined,
    ipAddress: string | undefined,
    { credential: response, sealed, device }: NewPasskey,
  ): Promise<void> {
    const { ceremony, credential } = await this.finishRegistration(ceremonyToken, "passkey", response);
    if (ceremony.accountId !== account.id) {
      throw new ApiError("ceremony_expired");
    }
    this.database.transaction((tx) => {
      this.insertPasskey(tx, account.id, credential, device);
      if (sealed !== undefined) this.keys.putPasskeyCopy(tx, account.id, credential.id, sealed);
    });
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("passkey_added", { account, ipAddress }, {});
    if (sealed !== undefined) {
      this.audit.record("unlock_method_added", { account, ipAddress }, { method: "passkey" });
    }
  }

  /**
   * Removes a passkey of the account, with the copy of the account key it unlocked, and closes the other sessions,
   * which it may have opened. Refused for the last way to sign in, and for the last way to unlock the account key.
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
      if (own.length === 1 && this.passwords.of(account.id) === undefined) {
        throw new ApiError("last_sign_in_method");
      }
      if (this.keys.isLastUnlockMethod(account.id, passkeyId)) {
        throw new ApiError("last_unlock_method");
      }
      tx.delete(passkeys).where(eq(passkeys.id, passkeyId)).run();
    });
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("passkey_removed", { account, ipAddress }, {});
  }

  // The password and its TOTP (docs/adr/0057).

  /** A TOTP secret to show, for the password that a person is choosing: kept once that password comes with a code. */
  startPasswordTotp(account: AccountRef): StartedCeremony<NewTotp> {
    return this.startTotp("password", account);
  }

  /**
   * Lets the account sign in with a password, or changes it: the copy of the account key it opens takes the place of the
   * former one. With a code, the TOTP started for it comes along; without, the account keeps the one it has. Every other
   * session closes, and this one is renewed.
   */
  setPassword(
    account: AccountRef,
    by: SignedInRequest["confirmedBy"],
    input: { readonly password: NewPassword; readonly sealed: SealedCopy; readonly code?: string | undefined },
    ceremonyToken: string | undefined,
    ipAddress: string | undefined,
  ): NewSession {
    const before = this.passwords.of(account.id);
    // A new TOTP that comes with the password takes the place of the one before, as on its own.
    if (input.code !== undefined && before !== undefined) this.checkCurrentCode(account, by);
    const secret = input.code === undefined ? undefined : this.totpStarted(ceremonyToken, "password", account);
    this.database.transaction((tx) => {
      this.passwords.set(tx, account, input.password, input.sealed);
      this.keys.putPasswordCopy(tx, account.id, input.sealed);
      if (secret !== undefined) {
        this.passwords.setTotp(tx, account.id, secret, input.code ?? "");
      }
    });
    this.ceremonies.take(ceremonyToken, "password");
    const actor = { account, ipAddress };
    this.audit.record(before === undefined ? "password_set" : "password_changed", actor, {});
    if (secret !== undefined) {
      this.audit.record("totp_turned_on", actor, { replaced: before?.totp ?? false });
    }
    return this.keys.renewSessions(account.id);
  }

  /**
   * Replaces the account key that nothing opens any more, with the way in that opens the new one (docs/adr/0057): after
   * every way in is lost, or in the last resort. With a code, the TOTP started for the new password comes along. A
   * person who came back with a recovery code lost the phone of the former TOTP, perhaps: it goes, unless replaced.
   */
  resetAccountKey(
    account: AccountRef,
    by: SignedInRequest["confirmedBy"],
    { code, ...input }: Omit<AccountKeyReset, "withPassword"> & { readonly code?: string | undefined },
    ceremonyToken: string | undefined,
    ipAddress: string | undefined,
  ): NewSession {
    if (code !== undefined && input.password === undefined) {
      throw new ApiError("invalid_request");
    }
    const before = this.passwords.of(account.id);
    if (code !== undefined && before !== undefined) this.checkCurrentCode(account, by);
    const secret = code === undefined ? undefined : this.totpStarted(ceremonyToken, "password", account);
    const forgotten = secret === undefined && before?.totp === true && by === "recovery_code";
    const actor = { account, ipAddress };
    const session = this.keys.resetAccountKey(actor, {
      ...input,
      withPassword: (tx) => {
        if (secret !== undefined) this.passwords.setTotp(tx, account.id, secret, code ?? "");
        else if (forgotten) this.passwords.removeTotp(account.id, tx);
      },
    });
    this.ceremonies.take(ceremonyToken, "password");
    if (input.password !== undefined) {
      this.audit.record(before === undefined ? "password_set" : "password_changed", actor, {});
    } else if (before !== undefined) {
      this.audit.record("password_removed", actor, { keptForBackups: false });
    }
    if (secret !== undefined) {
      this.audit.record("totp_turned_on", actor, { replaced: before?.totp ?? false });
    } else if (forgotten && input.password !== undefined) {
      this.audit.record("totp_turned_off", actor, {});
    }
    return session;
  }

  /**
   * Stops signing in with the password, and closes the other sessions. Refused for the last way to sign in. The
   * password stays the passphrase of the keys when nothing else opens them.
   */
  removePassword(account: AccountRef, sessionToken: string, ipAddress: string | undefined): void {
    const keptForBackups = this.database.transaction((tx) => {
      const ways = this.waysIn(account.id);
      if (!ways.password) {
        throw new ApiError("password_missing");
      }
      if (ways.passkeys === 0) {
        throw new ApiError("last_sign_in_method");
      }
      tx.delete(passwords).where(eq(passwords.accountId, account.id)).run();
      return this.keys.dropPasswordCopy(tx, account.id);
    });
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("password_removed", { account, ipAddress }, { keptForBackups });
  }

  /**
   * A TOTP secret to show, for the account's password: to turn the TOTP on, or to move it to another phone. The person
   * confirmed, with the current code when there is one; the first code of the new secret ends it.
   */
  beginTotp(account: AccountRef, by: SignedInRequest["confirmedBy"]): StartedCeremony<NewTotp> {
    this.checkCurrentCode(account, by);
    return this.startTotp("totp", account);
  }

  /** Keeps the TOTP once a code proves the application holds it, and closes the sessions opened without it. */
  finishTotp(
    account: AccountRef,
    sessionToken: string,
    ceremonyToken: string | undefined,
    code: string,
    ipAddress: string | undefined,
  ): void {
    const replaced = this.passwords.of(account.id)?.totp ?? false;
    const secret = this.totpStarted(ceremonyToken, "totp", account);
    this.database.transaction((tx) => {
      this.passwords.setTotp(tx, account.id, secret, code);
    });
    this.ceremonies.take(ceremonyToken, "totp");
    this.sessions.closeOthers(account.id, sessionToken);
    this.audit.record("totp_turned_on", { account, ipAddress }, { replaced });
  }

  removeTotp(account: AccountRef, by: SignedInRequest["confirmedBy"], ipAddress: string | undefined): void {
    this.checkCurrentCode(account, by);
    if (this.passwords.of(account.id)?.totp !== true) {
      throw new ApiError("totp_missing");
    }
    this.passwords.removeTotp(account.id);
    this.audit.record("totp_turned_off", { account, ipAddress }, {});
  }

  /**
   * Turning the TOTP off, or replacing it, wants the current code: a passkey does not show that the person still has the
   * phone. A recovery code just used does without, since the phone may be what was lost.
   */
  private checkCurrentCode(account: AccountRef, by: SignedInRequest["confirmedBy"]): void {
    const own = this.passwords.of(account.id);
    if (own === undefined) {
      throw new ApiError("password_missing");
    }
    if (own.totp && by !== "password_totp" && by !== "recovery_code") {
      throw new ApiError("totp_needed");
    }
  }

  private startTotp(kind: "password" | "totp", account: AccountRef): StartedCeremony<NewTotp> {
    const secret = newTotpSecret();
    const data = { accountId: account.id, totpSecret: secret };
    const ceremonyToken = this.ceremonies.start(kind, newToken(), data, PASSWORD_SETUP_LIFETIME);
    return { options: this.newTotp(secret, account.name), ceremonyToken };
  }

  private totpStarted(ceremonyToken: string | undefined, kind: "password" | "totp", account: AccountRef): string {
    const ceremony = this.ceremonies.peek(ceremonyToken, kind);
    if (ceremony?.accountId !== account.id || ceremony.totpSecret === null) {
      throw new ApiError("ceremony_expired");
    }
    return ceremony.totpSecret;
  }

  private newTotp(secret: string, name: string): NewTotp {
    return { secret, address: totpAddress(secret, name, new URL(this.config.origin).hostname) };
  }

  /**
   * Makes the recovery codes of the account, shown once: the first ones, or new ones in place of all the others, which
   * also closes its other sessions. `onlyFirst`: the browser confirmed, not the person, who alone replaces codes.
   */
  makeRecoveryCodes(
    account: AccountRef,
    sessionToken: string,
    onlyFirst: boolean,
    ipAddress: string | undefined,
  ): string[] {
    const { codes, first } = this.database.transaction((tx) => {
      const removed = tx.delete(recoveryCodes).where(eq(recoveryCodes.accountId, account.id)).run().changes;
      if (onlyFirst && removed > 0) {
        throw new ApiError("confirmation_required");
      }
      return { codes: this.insertRecoveryCodes(tx, account.id), first: removed === 0 };
    });
    if (first) {
      this.audit.record("recovery_codes_created", { account, ipAddress }, {});
    } else {
      this.sessions.closeOthers(account.id, sessionToken);
      this.audit.record("recovery_codes_replaced", { account, ipAddress }, {});
    }
    return codes;
  }

  /** Whether the account ever had recovery codes, used up or not: the visit ends only once it did. */
  hasRecoveryCodes(accountId: string): boolean {
    const any = this.database
      .select({ hash: recoveryCodes.codeHash })
      .from(recoveryCodes)
      .where(eq(recoveryCodes.accountId, accountId))
      .limit(1)
      .get();
    return any !== undefined;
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

  /**
   * Starts the creation of an account with a password: the identifier its key will be sealed for, and the TOTP secret to
   * show when the choice asks for one. It leaves the time to install an application.
   */
  private startPassword(
    kind: "setup_password" | "invitation_password",
    user: { readonly name: string; readonly totp: boolean; readonly invitationId?: string },
  ): StartedCeremony<PasswordSetup> {
    if (this.passwords.nameTaken(this.database, user.name)) {
      throw new ApiError("name_taken");
    }
    const accountId = newId();
    const secret = user.totp ? newTotpSecret() : null;
    const ceremonyToken = this.ceremonies.start(
      kind,
      newToken(),
      { accountId, accountName: user.name, invitationId: user.invitationId ?? null, totpSecret: secret },
      PASSWORD_SETUP_LIFETIME,
    );
    return {
      options: {
        accountId,
        installationId: this.keys.installationId(),
        totp: secret === null ? null : this.newTotp(secret, user.name),
      },
      ceremonyToken,
    };
  }

  /** Creates the account in one transaction. A TOTP code typed wrong leaves the ceremony as it is, to type another. */
  private finishPassword(
    ceremonyToken: string | undefined,
    kind: "setup_password" | "invitation_password",
    input: NewPasswordAccount,
    create: (tx: Transaction, account: AccountRef, invitationId: string | null) => OpenedSession,
  ): OpenedSession {
    const ceremony = this.ceremonies.peek(ceremonyToken, kind);
    if (ceremony?.accountId == null || ceremony.accountName === null) {
      throw new ApiError("ceremony_expired");
    }
    const account = { id: ceremony.accountId, name: ceremony.accountName };
    const secret = ceremony.totpSecret;
    const created = this.database.transaction((tx) => {
      const opened = create(tx, account, ceremony.invitationId);
      if (secret !== null) {
        this.passwords.setTotp(tx, account.id, secret, input.code ?? "");
      }
      return opened;
    });
    this.ceremonies.take(ceremonyToken, kind);
    return created;
  }

  private insertWithPassword(
    tx: Transaction,
    account: AccountRef,
    { password, accountKey, browserKey }: NewPasswordAccount,
    via: "setup_token" | "invitation",
    ipAddress: string | undefined,
  ): OpenedSession {
    this.insertAccount(tx, { ...account, userHandle: randomBytes(32).toString("base64url") });
    this.passwords.set(tx, account, password, accountKey.sealed);
    const created = this.openCreated(account, via, ipAddress, browserKey);
    const copy = { method: "passphrase" as const, sealed: accountKey.sealed };
    this.keys.insertAccountKey(tx, { account, ipAddress }, accountKey.publicKey, copy);
    return created;
  }

  private insertAccount(
    tx: Transaction,
    { id, name, userHandle }: AccountRef & { readonly userHandle: string },
  ): AccountRef {
    const createdAt = this.clock.now().toISOString();
    tx.insert(accounts).values({ id, name, role: "administrator", userHandle, createdAt }).run();
    return { id, name };
  }

  /** What follows any creation: the audit log and the first session. The recovery codes come later in the visit. */
  private openCreated(
    account: AccountRef,
    via: "setup_token" | "invitation",
    ipAddress: string | undefined,
    browserKey?: string,
  ): OpenedSession {
    this.audit.record("account_created", { account, ipAddress }, { via });
    return this.openSession(account, "registration", browserKey);
  }

  private insertPasskey(
    tx: Transaction | Database,
    accountId: string,
    credential: NewCredential,
    device: Device | undefined,
  ): void {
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
        device: device ?? null,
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
