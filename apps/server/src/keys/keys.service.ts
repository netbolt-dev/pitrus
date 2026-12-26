import { randomBytes } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import {
  type AgentId,
  agentId as readAgentId,
  parsePublicKey,
  parseVerifyingKey,
  verifyRescueCopy,
  verifySignature,
} from "@pitrus/core";
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { and, asc, eq, isNotNull, isNull, ne } from "drizzle-orm";

import { CeremoniesService, type StartedCeremony } from "../accounts/ceremonies.service.js";
import { type NewPassword, PasswordsService } from "../accounts/passwords.service.js";
import { WebAuthnService } from "../accounts/webauthn.service.js";
import { AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import {
  accountKeyCopies,
  accountKeys,
  accounts,
  agents,
  masterKey,
  passkeys,
  passwords,
  rescuedSigningKeys,
  sealedSecrets,
  sealedSigningKeys,
} from "../database/schema.js";
import { ApiError } from "../security/api-error.js";
import { type NewSession, SessionsService } from "../security/sessions.service.js";
import { InstallationIdentity } from "./installation-identity.js";
import { type SealedCopy, sealedCopy, type SignedRescueCopy } from "./sealed-forms.js";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The protector ID of the passphrase copy; a passkey copy has the credential ID of its passkey. */
export const PASSPHRASE = "passphrase";

/** How long a challenge to prove that the browser holds the master key stays usable. */
export const POSSESSION_CHALLENGE_LIFETIME = 5 * 60 * 1000;

/**
 * What a proof of possession allows: one change of the sealed copies of the master key, or giving an account what the
 * rescue file opens.
 */
export type PossessionAction = "keep" | "stop_keeping" | "recover";

export interface PossessionContext {
  readonly action: PossessionAction;
  readonly accountId: string;
  readonly masterPublicKey: string;
  readonly installationId: string;
  /** The challenge the server gave for this proof, used once. */
  readonly challenge: string;
}

/**
 * The message the browser signs with the certification key, derived from the master private key, to prove that it
 * holds the master key before Pitrus changes its sealed copies (docs/adr/0011). Versioned, and bound to the action,
 * the account, the master key, the installation and a challenge of the server: a proof serves once, for one action.
 */
export function possessionMessage(context: PossessionContext): Uint8Array {
  return new TextEncoder().encode(
    [
      "pitrus master key possession v2",
      context.action,
      context.accountId,
      context.masterPublicKey,
      context.installationId,
      context.challenge,
    ].join("\n"),
  );
}

export type SecretName = (typeof sealedSecrets.$inferSelect)["secret"];

/** A sealed copy of an account key: for a passkey, by its credential ID, or for the passphrase. */
export type NewCopy =
  | { readonly method: "passkey"; readonly credentialId: string; readonly sealed: SealedCopy }
  | { readonly method: "passphrase"; readonly sealed: SealedCopy };

export interface AccountRef {
  readonly id: string;
  readonly name: string;
}

export interface Actor {
  readonly account: AccountRef;
  readonly ipAddress: string | undefined;
}

export interface PossessionProof {
  /** The challenge the server gave. */
  readonly challenge: string;
  /** The Ed25519 signature of {@link possessionMessage}, base64url. */
  readonly signature: string;
}

/**
 * What the master key of the rescue file gives back to an account (docs/adr/0057), opened by the browser and sealed to
 * the account's own key.
 */
export interface Rescue {
  readonly proof: PossessionProof;
  /** The master key, for Pitrus to keep it; absent where each restore asks for the file. */
  readonly masterKey?: string | undefined;
  /** The signing keys of agents, by agent, from their rescue copies. */
  readonly signingKeys: Readonly<Record<string, string>>;
}

/** A new account key, in place of one that nothing opens any more. */
export interface AccountKeyReset {
  readonly publicKey: string;
  readonly copy: NewCopy;
  /** The password that opens the new key and signs in, when the person chose one. */
  readonly password?: NewPassword | undefined;
  readonly rescue?: Rescue | undefined;
  /** What goes with that password, in the same transaction. */
  readonly withPassword?: (tx: Transaction) => void;
}

/** What an administrator shares with another, sealed to the account key the sharer checked. */
export interface Share {
  readonly accountId: string;
  /** The account key the browser sealed to: if it changed meanwhile, nothing is stored. */
  readonly publicKey: string;
  /** The sharer checked its fingerprint with its owner: required while the key is not confirmed. */
  readonly confirmKey: boolean;
  readonly masterKey?: string | undefined;
  readonly platformKey?: string | undefined;
  /** The signing keys of agents, by agent, each sealed to the recipient's account key (docs/adr/0027). */
  readonly signingKeys?: Readonly<Record<string, string>> | undefined;
}

/** The secrets sealed to an account key, which the browser opens with that key. */
export interface SealedKeys {
  readonly publicKey: string;
  readonly masterKey: string | null;
  readonly platformKey: string | null;
  /** The signing keys of the agents in service the account holds, by agent. */
  readonly signingKeys: Readonly<Record<string, string>>;
  /**
   * The agents among those whose key the rescue file does not give back yet, with the verifying key of each, and the
   * master key to seal them to (docs/adr/0057). Null when there is nothing to do.
   */
  readonly withoutRescueCopy: {
    readonly masterPublicKey: string;
    readonly agents: Readonly<Record<string, string>>;
  } | null;
}

/** What the browser receives after an unlock: the sealed forms it opens, and nothing it could not seal itself. */
export interface UnlockMaterial extends SealedKeys {
  /** The passkey that confirmed; null when a password did. */
  readonly credentialId: string | null;
  /** The copy of the account key sealed for that passkey, if it has one. */
  readonly passkeyCopy: SealedCopy | null;
  readonly passphraseCopy: SealedCopy | null;
}

/**
 * The sealed keys (docs/adr/0011): each administrator's account key, its sealed copies, the master key and the secrets
 * sealed to the account keys. The server keeps public keys and sealed forms only; it never sees what opens them, and
 * checks what it can: who owns what, and that the browser holds the master key before it changes its copies.
 */
@Injectable()
export class KeysService {
  readonly #challenges = new Map<string, { accountId: string; action: PossessionAction; expiresAt: number }>();

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(WebAuthnService) private readonly webauthn: WebAuthnService,
    @Inject(CeremoniesService) private readonly ceremonies: CeremoniesService,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(InstallationIdentity) private readonly identity: InstallationIdentity,
    @Inject(PasswordsService) private readonly passwords: PasswordsService,
  ) {}

  /** The identity of the installation, made the first time it is asked for. */
  installationId(): string {
    return this.identity.id();
  }

  /**
   * What the interface needs to lead an administrator through the first visit, and the other administrators whose
   * account key no one has vouched for yet, which every page shows: a new administrator, a key not made yet, a key
   * made or replaced and not confirmed.
   */
  summary(accountId: string) {
    const master = this.database.select({ kept: masterKey.kept }).from(masterKey).get();
    const own = this.database
      .select({ id: accountKeys.accountId })
      .from(accountKeys)
      .where(eq(accountKeys.accountId, accountId))
      .get();
    const unconfirmedKeys = this.database
      .select({
        id: accounts.id,
        name: accounts.name,
        accountCreatedAt: accounts.createdAt,
        keyCreatedAt: accountKeys.createdAt,
        replacedAt: accountKeys.replacedAt,
        confirmedAt: accountKeys.confirmedAt,
      })
      .from(accounts)
      .leftJoin(accountKeys, eq(accountKeys.accountId, accounts.id))
      .where(ne(accounts.id, accountId))
      .orderBy(asc(accounts.createdAt))
      .all()
      .filter((row) => row.confirmedAt === null)
      .map((row) => ({
        id: row.id,
        name: row.name,
        state: row.keyCreatedAt === null ? "no_key" : row.replacedAt === null ? "new_key" : "replaced_key",
        since: row.replacedAt ?? row.keyCreatedAt ?? row.accountCreatedAt,
      }));
    return {
      installationId: this.installationId(),
      masterKey: master === undefined ? "missing" : master.kept ? "kept" : "not_kept",
      accountKey: own !== undefined,
      unconfirmedKeys,
    };
  }

  overview(accountId: string) {
    const master = this.database.select().from(masterKey).get();
    const own = this.database.select().from(accountKeys).where(eq(accountKeys.accountId, accountId)).get();
    const copies = this.database
      .select({ protectorId: accountKeyCopies.protectorId, method: accountKeyCopies.protector })
      .from(accountKeyCopies)
      .where(eq(accountKeyCopies.accountId, accountId))
      .all();
    const secrets = this.database
      .select({ secret: sealedSecrets.secret, accountId: sealedSecrets.accountId })
      .from(sealedSecrets)
      .all();
    const holds = (secret: SecretName, account: string) =>
      secrets.some((row) => row.secret === secret && row.accountId === account);
    const administrators = this.database
      .select({
        id: accounts.id,
        name: accounts.name,
        publicKey: accountKeys.publicKey,
        keyCreatedAt: accountKeys.createdAt,
        confirmedAt: accountKeys.confirmedAt,
        replacedAt: accountKeys.replacedAt,
      })
      .from(accounts)
      .leftJoin(accountKeys, eq(accountKeys.accountId, accounts.id))
      .orderBy(asc(accounts.createdAt))
      .all()
      .map(({ confirmedAt, ...row }) => ({
        ...row,
        keyConfirmed: confirmedAt !== null,
        masterKey: holds("master_key", row.id),
        platformKey: holds("platform_key", row.id),
      }));
    return {
      masterKey:
        master === undefined
          ? null
          : {
              publicKey: master.publicKey,
              certificationKey: master.certificationKey,
              kept: master.kept,
              createdAt: master.createdAt,
            },
      accountKey:
        own === undefined
          ? null
          : {
              publicKey: own.publicKey,
              createdAt: own.createdAt,
              passkeys: copies.filter((copy) => copy.method === "passkey").map((copy) => copy.protectorId),
              passphrase: copies.some((copy) => copy.method === "passphrase"),
            },
      agentsWithoutRescueCopy: this.agentsWithoutRescueCopy(),
      platformKeySealed: secrets.some((row) => row.secret === "platform_key"),
      masterKeyCopies: secrets.filter((row) => row.secret === "master_key").length,
      administrators,
    };
  }

  // The account key.

  /** Records the account key of an administrator, with its first sealed copy. */
  createAccountKey(actor: Actor, publicKey: string, copy: NewCopy): void {
    this.database.transaction((tx) => {
      this.insertAccountKey(tx, actor, publicKey, copy);
    });
  }

  /** The same, in the transaction that creates the account with a password (docs/adr/0057). */
  insertAccountKey(tx: Transaction, actor: Actor, publicKey: string, copy: NewCopy): void {
    const key = this.publicKey(publicKey);
    if (this.accountKeyOf(tx, actor.account.id) !== undefined) {
      throw new ApiError("account_key_exists");
    }
    tx.insert(accountKeys).values({ accountId: actor.account.id, publicKey: key, createdAt: this.now() }).run();
    this.putCopy(tx, actor.account.id, copy);
    this.audit.record("account_key_created", actor, { method: copy.method });
  }

  /**
   * Replaces an account key that its administrator can no longer open: the secrets sealed to the old key go with it,
   * and another administrator, or the master key file, gives them back. The new key waits for a confirmation before
   * anyone seals to it but by a share that checks it; the other sessions of the account close. If nobody holds a
   * copy of the master key any more, Pitrus no longer counts it as kept. A password opened the old key: it goes with
   * it, unless a new one comes with the new key. With what the rescue file opened, the new key gets it at once, and
   * needs nobody's confirmation.
   */
  resetAccountKey(actor: Actor, { publicKey, copy, password, rescue, withPassword }: AccountKeyReset): NewSession {
    const key = this.publicKey(publicKey);
    const installationId = this.installationId();
    const { recovered, masterNoLongerKept } = this.database.transaction((tx) => {
      tx.delete(accountKeys).where(eq(accountKeys.accountId, actor.account.id)).run();
      tx.insert(accountKeys)
        .values({ accountId: actor.account.id, publicKey: key, createdAt: this.now(), replacedAt: this.now() })
        .run();
      this.putCopy(tx, actor.account.id, copy);
      this.replacePassword(tx, actor.account, copy, password);
      withPassword?.(tx);
      const recovered = rescue === undefined ? undefined : this.putRescue(tx, actor, rescue, installationId);
      const master = tx.select({ kept: masterKey.kept }).from(masterKey).get();
      const masterNoLongerKept = master?.kept === true && !this.hasAnyCopy(tx, "master_key");
      if (masterNoLongerKept) {
        tx.update(masterKey).set({ kept: false }).run();
      }
      return { recovered, masterNoLongerKept };
    });
    const renewed = this.renewSessions(actor.account.id);
    this.audit.record("account_key_reset", actor, {});
    if (recovered !== undefined) {
      this.recordRescue(actor, recovered);
    }
    if (masterNoLongerKept) {
      this.audit.record("master_key_kept", actor, { kept: false });
    }
    return renewed;
  }

  /**
   * Closes every session of the account, this one included, and opens a new one for the browser that confirmed: a
   * thief who copied the cookie of this very session loses it too. The new session is bound to no browser: the next
   * unlock binds it, at the simple level (docs/adr/0054). Whoever signed in with a recovery code has a way to sign in
   * again: its grace does not start over.
   */
  renewSessions(accountId: string): NewSession {
    this.sessions.closeOthers(accountId);
    return this.sessions.open(accountId, this.passwords.of(accountId) === undefined ? "passkey" : "password");
  }

  /** The password of an account whose key is replaced: the new one that comes with it, or none any more. */
  private replacePassword(tx: Transaction, account: AccountRef, copy: NewCopy, password?: NewPassword): void {
    if (password !== undefined) {
      if (copy.method !== "passphrase") {
        throw new ApiError("invalid_request");
      }
      this.passwords.set(tx, account, password, copy.sealed);
      return;
    }
    const removed = tx.delete(passwords).where(eq(passwords.accountId, account.id)).run().changes > 0;
    const passkey = tx.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.accountId, account.id)).get();
    if (removed && passkey === undefined) {
      throw new ApiError("last_sign_in_method");
    }
  }

  /**
   * Seals the account key under a password that signs in (docs/adr/0057), in the transaction that sets it: in place of
   * the passphrase, or of the password before.
   */
  putPasswordCopy(tx: Transaction, accountId: string, sealed: SealedCopy): void {
    if (this.accountKeyOf(tx, accountId) === undefined) {
      throw new ApiError("account_key_missing");
    }
    this.putCopy(tx, accountId, { method: "passphrase", sealed });
  }

  /** Seals the account key for a passkey, in the transaction that adds it. */
  putPasskeyCopy(tx: Transaction, accountId: string, credentialId: string, sealed: SealedCopy): void {
    if (this.accountKeyOf(tx, accountId) === undefined) {
      throw new ApiError("account_key_missing");
    }
    this.putCopy(tx, accountId, { method: "passkey", credentialId, sealed });
  }

  /**
   * Deletes the copy a password opened, once it no longer signs in, unless nothing else opens the account key: it is
   * then the passphrase of the keys, and only that. Whether it stays.
   */
  dropPasswordCopy(tx: Transaction, accountId: string): boolean {
    const own = eq(accountKeyCopies.accountId, accountId);
    const copies = tx.select({ protectorId: accountKeyCopies.protectorId }).from(accountKeyCopies).where(own).all();
    if (copies.length <= 1) {
      return copies.length === 1;
    }
    tx.delete(accountKeyCopies)
      .where(and(own, eq(accountKeyCopies.protectorId, PASSPHRASE)))
      .run();
    return false;
  }

  /** @throws {ApiError} `password_signs_in` for a passphrase that is also the password: it changes with the sign-in. */
  private checkNotPassword(accountId: string): void {
    if (this.passwords.of(accountId) !== undefined) {
      throw new ApiError("password_signs_in");
    }
  }

  /** Adds a way to open the account key: a passkey or the passphrase that has no copy yet. */
  addUnlockMethod(actor: Actor, copy: NewCopy): void {
    this.database.transaction((tx) => {
      if (this.accountKeyOf(tx, actor.account.id) === undefined) {
        throw new ApiError("account_key_missing");
      }
      if (this.copyOf(tx, actor.account.id, copy.method === "passkey" ? copy.credentialId : PASSPHRASE)) {
        throw new ApiError("unlock_method_exists");
      }
      this.putCopy(tx, actor.account.id, copy);
    });
    this.audit.record("unlock_method_added", actor, { method: copy.method });
  }

  /**
   * Changes the passphrase: its copy is replaced by one sealed with the new passphrase, and the other sessions of the
   * account close.
   */
  changePassphrase(actor: Actor, sealed: SealedCopy): NewSession {
    this.checkNotPassword(actor.account.id);
    this.database.transaction((tx) => {
      if (!this.copyOf(tx, actor.account.id, PASSPHRASE)) {
        throw new ApiError("unlock_method_missing");
      }
      tx.delete(accountKeyCopies)
        .where(and(eq(accountKeyCopies.accountId, actor.account.id), eq(accountKeyCopies.protectorId, PASSPHRASE)))
        .run();
      this.putCopy(tx, actor.account.id, { method: "passphrase", sealed });
    });
    const renewed = this.renewSessions(actor.account.id);
    this.audit.record("passphrase_changed", actor, {});
    return renewed;
  }

  /** Removes a way to open the account key, unless it is the last one. */
  removeUnlockMethod(actor: Actor, protectorId: string): void {
    if (protectorId === PASSPHRASE) {
      this.checkNotPassword(actor.account.id);
    }
    const method = this.database.transaction((tx) => {
      const copies = tx
        .select({ protectorId: accountKeyCopies.protectorId, method: accountKeyCopies.protector })
        .from(accountKeyCopies)
        .where(eq(accountKeyCopies.accountId, actor.account.id))
        .all();
      const removed = copies.find((copy) => copy.protectorId === protectorId);
      if (removed === undefined) {
        throw new ApiError("unlock_method_missing");
      }
      if (copies.length === 1) {
        throw new ApiError("last_unlock_method");
      }
      tx.delete(accountKeyCopies)
        .where(and(eq(accountKeyCopies.accountId, actor.account.id), eq(accountKeyCopies.protectorId, protectorId)))
        .run();
      return removed.method;
    });
    this.audit.record("unlock_method_removed", actor, { method });
  }

  /** Whether removing this passkey would leave the account key with no way to open it. */
  isLastUnlockMethod(accountId: string, passkeyId: string): boolean {
    const copies = this.database
      .select({ protectorId: accountKeyCopies.protectorId })
      .from(accountKeyCopies)
      .where(eq(accountKeyCopies.accountId, accountId))
      .all();
    return copies.length === 1 && copies[0]?.protectorId === passkeyId;
  }

  // Unlocking.

  /** Options to confirm with one of the account's passkeys, before the sealed keys go to the browser. */
  async startUnlock(account: AccountRef): Promise<StartedCeremony<PublicKeyCredentialRequestOptionsJSON>> {
    const allowed = this.database
      .select({ id: passkeys.id, transports: passkeys.transports })
      .from(passkeys)
      .where(eq(passkeys.accountId, account.id))
      .all();
    const options = await this.webauthn.authenticationOptions(allowed);
    return { options, ceremonyToken: this.ceremonies.start("unlock", options.challenge, { accountId: account.id }) };
  }

  /**
   * Gives the sealed forms the browser opens, once a passkey of the account confirmed, or its password (without a
   * credential ID).
   */
  unlocked(actor: Actor, credentialId: string | null): UnlockMaterial {
    const material = this.material(actor.account.id, credentialId);
    if (material === undefined) {
      throw new ApiError("account_key_missing");
    }
    this.audit.record("keys_unlocked", actor, {});
    return material;
  }

  /**
   * The sealed forms after a sign-in that opens the keys (docs/adr/0054): its passkey has just confirmed, or its
   * password, without a credential ID then. Null for an account that has no key yet.
   */
  materialAfterSignIn(actor: Actor, credentialId: string | null): UnlockMaterial | null {
    const material = this.material(actor.account.id, credentialId);
    if (material === undefined) {
      return null;
    }
    this.audit.record("keys_unlocked", actor, {});
    return material;
  }

  /**
   * The sealed forms again, for a browser that remembers the account key and has just signed its request (docs/adr/0054):
   * no copy of the account key goes with them.
   */
  reopen(actor: Actor): SealedKeys {
    const sealed = this.sealedKeys(actor.account.id);
    if (sealed === undefined) {
      throw new ApiError("account_key_missing");
    }
    this.audit.record("keys_unlocked", actor, { remembered: true });
    return sealed;
  }

  private material(accountId: string, credentialId: string | null): UnlockMaterial | undefined {
    const sealed = this.sealedKeys(accountId);
    if (sealed === undefined) {
      return undefined;
    }
    const copies = this.database
      .select({ protectorId: accountKeyCopies.protectorId, sealed: accountKeyCopies.sealed })
      .from(accountKeyCopies)
      .where(eq(accountKeyCopies.accountId, accountId))
      .all();
    const copy = (protectorId: string): SealedCopy | null => {
      const stored = copies.find((row) => row.protectorId === protectorId)?.sealed;
      return stored === undefined ? null : sealedCopy.parse(JSON.parse(stored));
    };
    return {
      ...sealed,
      credentialId,
      passkeyCopy: credentialId === null ? null : copy(credentialId),
      passphraseCopy: copy(PASSPHRASE),
    };
  }

  private sealedKeys(accountId: string): SealedKeys | undefined {
    const own = this.accountKeyOf(this.database, accountId);
    if (own === undefined) {
      return undefined;
    }
    const secret = (name: SecretName) =>
      this.database
        .select({ sealed: sealedSecrets.sealed })
        .from(sealedSecrets)
        .where(and(eq(sealedSecrets.secret, name), eq(sealedSecrets.accountId, accountId)))
        .get()?.sealed ?? null;
    const held = this.database
      .select({
        agentId: sealedSigningKeys.agentId,
        sealed: sealedSigningKeys.sealed,
        verifyingKey: agents.verifyingKey,
        rescued: rescuedSigningKeys.agentId,
      })
      .from(sealedSigningKeys)
      .innerJoin(agents, eq(agents.id, sealedSigningKeys.agentId))
      .leftJoin(rescuedSigningKeys, eq(rescuedSigningKeys.agentId, agents.id))
      .where(and(eq(sealedSigningKeys.accountId, accountId), ne(agents.state, "retired")))
      .all();
    const uncovered = held.filter((row) => row.rescued === null);
    const master =
      uncovered.length === 0
        ? undefined
        : this.database.select({ publicKey: masterKey.publicKey }).from(masterKey).get();
    return {
      publicKey: own.publicKey,
      masterKey: secret("master_key"),
      platformKey: secret("platform_key"),
      signingKeys: Object.fromEntries(held.map((row) => [row.agentId, row.sealed])),
      withoutRescueCopy:
        master === undefined
          ? null
          : {
              masterPublicKey: master.publicKey,
              agents: Object.fromEntries(uncovered.map((row) => [row.agentId, row.verifyingKey])),
            },
    };
  }

  // The rescue copies of the agents' signing keys (docs/adr/0057).

  /** The agents in service whose key the rescue file would not give back, for the settings to name them. */
  agentsWithoutRescueCopy(): { readonly id: string; readonly serverName: string }[] {
    return this.database
      .select({ id: agents.id, serverName: agents.serverName })
      .from(agents)
      .leftJoin(rescuedSigningKeys, eq(rescuedSigningKeys.agentId, agents.id))
      .where(and(ne(agents.state, "retired"), isNull(rescuedSigningKeys.agentId)))
      .orderBy(asc(agents.serverName))
      .all();
  }

  /**
   * Records the rescue copies a browser made of the signing keys it opened. The agent's key signs its copy, which a
   * session alone cannot do; a copy that exists is kept as it is.
   */
  addRescueCopies(actor: Actor, copies: Readonly<Record<string, SignedRescueCopy>>): void {
    const added = this.database.transaction((tx) =>
      Object.entries(copies).filter(([agent, copy]) => {
        const row = tx
          .select({ verifyingKey: agents.verifyingKey })
          .from(agents)
          .where(and(eq(agents.id, agent), ne(agents.state, "retired")))
          .get();
        if (row === undefined) throw new ApiError("agent_not_found");
        return this.addRescueCopy(tx, readAgentId(agent), row.verifyingKey, copy);
      }),
    );
    if (added.length > 0) {
      this.audit.record("rescue_copies_added", actor, { agents: added.length });
    }
  }

  /** Records one, for an agent installed or being installed; whether it was missing. */
  addRescueCopy(tx: Transaction, agent: AgentId, verifyingKey: string, copy: SignedRescueCopy): boolean {
    const signed = { installationId: this.identity.idIn(tx), agent, sealed: copy.sealed };
    if (!verifyRescueCopy(signed, parseVerifyingKey(verifyingKey), Buffer.from(copy.signature, "base64url"))) {
      throw new ApiError("rescue_copy_refused");
    }
    return (
      tx
        .insert(rescuedSigningKeys)
        .values({ agentId: agent, sealed: copy.sealed, createdAt: this.now() })
        .onConflictDoNothing()
        .run().changes > 0
    );
  }

  // What the rescue file gives back to an account (docs/adr/0057).

  /**
   * What the browser of someone who holds the rescue file opens with it, and the challenge that proves it: the copies
   * are sealed to the master key alone, so whoever reads them without it learns nothing.
   */
  rescueOptions(actor: Actor) {
    const master = this.database.select({ publicKey: masterKey.publicKey, kept: masterKey.kept }).from(masterKey).get();
    if (master === undefined) {
      throw new ApiError("master_key_missing");
    }
    const copies = this.database
      .select({ id: agents.id, sealed: rescuedSigningKeys.sealed, verifyingKey: agents.verifyingKey })
      .from(rescuedSigningKeys)
      .innerJoin(agents, eq(agents.id, rescuedSigningKeys.agentId))
      .where(ne(agents.state, "retired"))
      .all();
    return {
      ...this.possessionChallenge(actor, "recover"),
      masterKey: master,
      signingKeys: Object.fromEntries(copies.map(({ id, ...copy }) => [id, copy])),
    };
  }

  /** Gives an account what the rescue file opens, when its key was replaced without the file, or before. */
  rescue(actor: Actor, rescue: Rescue): void {
    const installationId = this.installationId();
    const recovered = this.database.transaction((tx) => this.putRescue(tx, actor, rescue, installationId));
    this.recordRescue(actor, recovered);
  }

  /**
   * Stores for the actor alone what their browser sealed to the actor's own key, once it proved that it holds the
   * master key. That proof confirms the account key: nobody else has to vouch for it.
   */
  private putRescue(
    tx: Transaction,
    actor: Actor,
    { proof, masterKey: sealedMaster, signingKeys }: Rescue,
    installationId: string,
  ): { readonly agents: number; readonly keptAgain: boolean } {
    const master = this.checkPossession(tx, actor, "recover", proof, installationId);
    if (this.accountKeyOf(tx, actor.account.id) === undefined) {
      throw new ApiError("account_key_missing");
    }
    if (sealedMaster !== undefined) {
      this.putSecretCopies(tx, actor, "master_key", { [actor.account.id]: sealedMaster });
      tx.update(masterKey).set({ kept: true }).run();
    }
    const entries = Object.entries(signingKeys);
    for (const [agent, sealed] of entries) {
      const row = tx
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.id, agent), ne(agents.state, "retired")))
        .get();
      if (row === undefined) {
        throw new ApiError("agent_not_found");
      }
      const values = { sealed, createdAt: this.now() };
      tx.insert(sealedSigningKeys)
        .values({ agentId: agent, accountId: actor.account.id, ...values })
        .onConflictDoUpdate({ target: [sealedSigningKeys.agentId, sealedSigningKeys.accountId], set: values })
        .run();
    }
    this.confirmKey(tx, actor.account.id, actor.account.id);
    return { agents: entries.length, keptAgain: sealedMaster !== undefined && !master.kept };
  }

  private recordRescue(actor: Actor, recovered: { readonly agents: number; readonly keptAgain: boolean }): void {
    this.audit.record("account_recovered", actor, { agents: recovered.agents });
    if (recovered.keptAgain) {
      this.audit.record("master_key_kept", actor, { kept: true });
    }
  }

  // The master key.

  /**
   * Records the master key created in the browser: its public key, the certification key derived from it, and, when
   * Pitrus keeps it, its copies sealed to the account keys, the creator's among them. Once only.
   */
  createMasterKey(
    actor: Actor,
    input: {
      readonly publicKey: string;
      readonly certificationKey: string;
      readonly kept: boolean;
      readonly copies: Readonly<Record<string, string>>;
    },
  ): void {
    const publicKey = this.publicKey(input.publicKey);
    const certificationKey = this.verifyingKey(input.certificationKey);
    this.database.transaction((tx) => {
      if (tx.select({ id: masterKey.id }).from(masterKey).get() !== undefined) {
        throw new ApiError("master_key_exists");
      }
      tx.insert(masterKey)
        .values({ id: 1, publicKey, certificationKey, kept: input.kept, createdAt: this.now() })
        .run();
      if (input.kept) {
        this.putSecretCopies(tx, actor, "master_key", input.copies);
      }
      // Kept or not, the creator holds the key they just made: their account key counts as confirmed.
      this.confirmKey(tx, actor.account.id, actor.account.id);
    });
    this.audit.record("master_key_created", actor, { kept: input.kept });
  }

  /** A challenge for one proof that the browser holds the master key, for one action. */
  possessionChallenge(actor: Actor, action: PossessionAction): { challenge: string; installationId: string } {
    const now = this.clock.now().getTime();
    for (const [challenge, pending] of this.#challenges) {
      if (pending.expiresAt <= now) {
        this.#challenges.delete(challenge);
      }
    }
    const challenge = randomBytes(32).toString("base64url");
    this.#challenges.set(challenge, {
      accountId: actor.account.id,
      action,
      expiresAt: now + POSSESSION_CHALLENGE_LIFETIME,
    });
    return { challenge, installationId: this.installationId() };
  }

  /**
   * Keeps the master key sealed for the administrators given, after the browser proved it holds it. The actor's own
   * account key then counts as confirmed.
   */
  keepMasterKey(actor: Actor, proof: PossessionProof, copies: Readonly<Record<string, string>>): void {
    const installationId = this.installationId();
    const wasKept = this.database.transaction((tx) => {
      const master = this.checkPossession(tx, actor, "keep", proof, installationId);
      this.putSecretCopies(tx, actor, "master_key", copies);
      this.confirmKey(tx, actor.account.id, actor.account.id);
      tx.update(masterKey).set({ kept: true }).run();
      return master.kept;
    });
    if (!wasKept) {
      this.audit.record("master_key_kept", actor, { kept: true });
    }
  }

  /**
   * Stops keeping the master key: its sealed copies are deleted, and an administrator provides it at each restore.
   * The browser must prove it holds the key, so that a stolen session cannot leave the backups without one.
   */
  stopKeepingMasterKey(actor: Actor, proof: PossessionProof): void {
    const installationId = this.installationId();
    this.database.transaction((tx) => {
      this.checkPossession(tx, actor, "stop_keeping", proof, installationId);
      tx.delete(sealedSecrets).where(eq(sealedSecrets.secret, "master_key")).run();
      tx.update(masterKey).set({ kept: false }).run();
    });
    this.audit.record("master_key_kept", actor, { kept: false });
  }

  // The platform API key.

  /** Replaces the sealed platform API key, sealed to the account keys given, the actor's among them. */
  sealPlatformKey(actor: Actor, copies: Readonly<Record<string, string>>): void {
    this.database.transaction((tx) => {
      this.replacePlatformKey(tx, actor, copies);
    });
    this.audit.record("platform_key_sealed", actor, {});
  }

  /** As {@link sealPlatformKey}, with a change of the platform access, in its transaction. */
  replacePlatformKey(tx: Transaction, actor: Actor, copies: Readonly<Record<string, string>>): void {
    this.forgetPlatformKey(tx);
    this.putSecretCopies(tx, actor, "platform_key", copies);
  }

  /** Deletes the sealed platform API key: the platform access no longer keeps one. */
  forgetPlatformKey(tx: Transaction): void {
    tx.delete(sealedSecrets).where(eq(sealedSecrets.secret, "platform_key")).run();
  }

  // Sharing.

  /**
   * Seals for another administrator the secrets the actor holds and the other lacks: the browser opened them and
   * sealed them to the other's account key. Refused if that key changed since the browser read it, if it awaits a
   * confirmation the sharer did not give, or if the actor shares a secret they do not hold. A share that confirms
   * the key marks it confirmed. A copy that exists is kept as it is.
   */
  share(actor: Actor, input: Share): void {
    const other = this.database
      .select({
        id: accounts.id,
        name: accounts.name,
        publicKey: accountKeys.publicKey,
        confirmedAt: accountKeys.confirmedAt,
      })
      .from(accounts)
      .innerJoin(accountKeys, eq(accountKeys.accountId, accounts.id))
      .where(eq(accounts.id, input.accountId))
      .get();
    if (other === undefined || other.id === actor.account.id) {
      throw new ApiError("unknown_recipient");
    }
    if (other.publicKey !== input.publicKey) {
      throw new ApiError("key_changed");
    }
    if (other.confirmedAt === null && !input.confirmKey) {
      throw new ApiError("key_not_confirmed");
    }
    this.database.transaction((tx) => {
      const master = tx.select({ kept: masterKey.kept }).from(masterKey).get();
      const masterKept = master?.kept === true;
      const platformSealed = this.hasAnyCopy(tx, "platform_key");
      const entries: [SecretName, string | undefined][] = [
        ["master_key", masterKept ? input.masterKey : undefined],
        ["platform_key", input.platformKey],
      ];
      const signingKeys = Object.entries(input.signingKeys ?? {});
      // A share gives something: an empty one passes only to confirm a key while nothing at all is sealed.
      const carries = entries.some(([, sealed]) => sealed !== undefined) || signingKeys.length > 0;
      if (!carries && (other.confirmedAt !== null || masterKept || platformSealed)) {
        throw new ApiError("nothing_to_share");
      }
      // Confirming a key is vouching for it: only who holds the master key, when Pitrus keeps it, or else the platform
      // key, when it is sealed, or else an administrator whose own key is confirmed.
      if (other.confirmedAt === null) {
        const vouching: SecretName | undefined = masterKept
          ? "master_key"
          : platformSealed
            ? "platform_key"
            : undefined;
        const guarantor =
          vouching === undefined
            ? this.accountKeyOf(tx, actor.account.id)?.confirmedAt != null
            : this.holds(tx, vouching, actor.account.id);
        if (!guarantor) {
          throw new ApiError("not_a_guarantor");
        }
      }
      for (const [secret, sealed] of entries) {
        if (sealed === undefined) {
          continue;
        }
        if (!this.holds(tx, secret, actor.account.id)) {
          throw new ApiError("own_copy_missing");
        }
        tx.insert(sealedSecrets)
          .values({ secret, accountId: other.id, sealed, createdAt: this.now() })
          .onConflictDoNothing()
          .run();
      }
      for (const [agentId, sealed] of signingKeys) {
        const own = tx
          .select({ agentId: sealedSigningKeys.agentId })
          .from(sealedSigningKeys)
          .where(and(eq(sealedSigningKeys.agentId, agentId), eq(sealedSigningKeys.accountId, actor.account.id)))
          .get();
        if (own === undefined) {
          throw new ApiError("own_copy_missing");
        }
        tx.insert(sealedSigningKeys)
          .values({ agentId, accountId: other.id, sealed, createdAt: this.now() })
          .onConflictDoNothing()
          .run();
      }
      if (other.confirmedAt === null) {
        this.confirmKey(tx, other.id, actor.account.id);
      }
    });
    this.audit.record("keys_shared", actor, { withAccountId: other.id, withAccountName: other.name });
  }

  // Shared steps.

  /**
   * Verifies the answer of an account-bound ceremony (kind `unlock`), with user verification; the ID of the passkey
   * that answered.
   */
  async verifyAssertion(
    account: AccountRef,
    ceremonyToken: string | undefined,
    response: AuthenticationResponseJSON,
  ): Promise<string> {
    const ceremony = this.ceremonies.take(ceremonyToken, "unlock");
    if (ceremony?.accountId !== account.id) {
      throw new ApiError("ceremony_expired");
    }
    const passkey = this.database
      .select()
      .from(passkeys)
      .where(and(eq(passkeys.id, response.id), eq(passkeys.accountId, account.id)))
      .get();
    if (passkey === undefined) {
      throw new ApiError("unknown_passkey");
    }
    const counter = await this.webauthn.verifyAuthentication(response, ceremony.challenge, {
      id: passkey.id,
      publicKey: new Uint8Array(passkey.publicKey),
      counter: passkey.counter,
      transports: passkey.transports,
    });
    if (counter === undefined) {
      throw new ApiError("passkey_refused");
    }
    this.database.update(passkeys).set({ counter, lastUsedAt: this.now() }).where(eq(passkeys.id, passkey.id)).run();
    return passkey.id;
  }

  private copyOf(tx: Transaction, accountId: string, protectorId: string): boolean {
    return (
      tx
        .select({ id: accountKeyCopies.protectorId })
        .from(accountKeyCopies)
        .where(and(eq(accountKeyCopies.accountId, accountId), eq(accountKeyCopies.protectorId, protectorId)))
        .get() !== undefined
    );
  }

  private holds(tx: Transaction, secret: SecretName, accountId: string): boolean {
    return (
      tx
        .select({ id: sealedSecrets.accountId })
        .from(sealedSecrets)
        .where(and(eq(sealedSecrets.secret, secret), eq(sealedSecrets.accountId, accountId)))
        .get() !== undefined
    );
  }

  private confirmKey(tx: Transaction, accountId: string, by: string): void {
    tx.update(accountKeys)
      .set({ confirmedAt: this.now(), confirmedBy: by })
      .where(and(eq(accountKeys.accountId, accountId), isNull(accountKeys.confirmedAt)))
      .run();
  }

  private putCopy(tx: Transaction, accountId: string, copy: NewCopy): void {
    let protectorId = PASSPHRASE;
    let passkeyId: string | null = null;
    if (copy.method === "passkey") {
      const passkey = tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .where(and(eq(passkeys.id, copy.credentialId), eq(passkeys.accountId, accountId)))
        .get();
      if (passkey === undefined) {
        throw new ApiError("passkey_not_found");
      }
      protectorId = passkey.id;
      passkeyId = passkey.id;
    }
    const values = { protector: copy.method, passkeyId, sealed: JSON.stringify(copy.sealed), createdAt: this.now() };
    tx.insert(accountKeyCopies)
      .values({ accountId, protectorId, ...values })
      .onConflictDoUpdate({ target: [accountKeyCopies.accountId, accountKeyCopies.protectorId], set: values })
      .run();
  }

  /**
   * Writes copies of a secret for the actor and for administrators whose account key is confirmed: a new or replaced
   * key receives secrets only through a share that checks it.
   */
  private putSecretCopies(
    tx: Transaction,
    actor: Actor,
    secret: SecretName,
    copies: Readonly<Record<string, string>>,
  ): void {
    if (copies[actor.account.id] === undefined) {
      throw new ApiError(
        this.accountKeyOf(tx, actor.account.id) === undefined ? "account_key_missing" : "own_copy_missing",
      );
    }
    const keys = new Map(
      tx
        .select({ id: accountKeys.accountId, confirmedAt: accountKeys.confirmedAt })
        .from(accountKeys)
        .all()
        .map((row) => [row.id, row.confirmedAt !== null]),
    );
    for (const [accountId, sealed] of Object.entries(copies)) {
      const confirmed = keys.get(accountId);
      if (confirmed === undefined) {
        throw new ApiError("unknown_recipient");
      }
      if (!confirmed && accountId !== actor.account.id) {
        throw new ApiError("key_not_confirmed");
      }
      tx.insert(sealedSecrets)
        .values({ secret, accountId, sealed, createdAt: this.now() })
        .onConflictDoUpdate({
          target: [sealedSecrets.secret, sealedSecrets.accountId],
          set: { sealed, createdAt: this.now() },
        })
        .run();
    }
  }

  private checkPossession(
    tx: Transaction,
    actor: Actor,
    action: PossessionAction,
    proof: PossessionProof,
    installationId: string,
  ): typeof masterKey.$inferSelect {
    const master = tx.select().from(masterKey).get();
    if (master === undefined) {
      throw new ApiError("master_key_missing");
    }
    const pending = this.#challenges.get(proof.challenge);
    this.#challenges.delete(proof.challenge);
    const message = possessionMessage({
      action,
      accountId: actor.account.id,
      masterPublicKey: master.publicKey,
      installationId,
      challenge: proof.challenge,
    });
    if (
      pending === undefined ||
      pending.expiresAt <= this.clock.now().getTime() ||
      pending.accountId !== actor.account.id ||
      pending.action !== action ||
      !verifySignature(parseVerifyingKey(master.certificationKey), message, Buffer.from(proof.signature, "base64url"))
    ) {
      throw new ApiError("possession_refused");
    }
    return master;
  }

  private hasAnyCopy(tx: Transaction, secret: SecretName): boolean {
    return (
      tx
        .select({ id: sealedSecrets.accountId })
        .from(sealedSecrets)
        .where(and(eq(sealedSecrets.secret, secret), isNotNull(sealedSecrets.sealed)))
        .get() !== undefined
    );
  }

  private accountKeyOf(tx: Transaction | Database, accountId: string) {
    return tx.select().from(accountKeys).where(eq(accountKeys.accountId, accountId)).get();
  }

  private publicKey(text: string): string {
    try {
      return parsePublicKey(text);
    } catch {
      throw new ApiError("invalid_request");
    }
  }

  private verifyingKey(text: string): string {
    try {
      return parseVerifyingKey(text);
    } catch {
      throw new ApiError("invalid_request");
    }
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
}
