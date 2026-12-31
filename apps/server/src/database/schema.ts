// The tool data: accounts, their passkeys and recovery codes, sessions, invitations, the sealed keys, the settings, the
// registry of agents and protected databases, and the audit log.
// Times are ISO 8601 strings in UTC, which sort in time order. Secrets are stored as SHA-256 hashes only: the
// tokens and codes they come from have 128 bits of entropy or more (80 for recovery codes), out of reach of a
// brute force, so no slow hash is needed.
// A change here needs a migration: `pnpm --filter @pitrus/server db:generate`, checked by database.test.ts.
import { sql } from "drizzle-orm";
import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import type { Device } from "../accounts/device.js";
import type { AuditDetails } from "../audit/audit-actions.js";

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  role: text("role", { enum: ["administrator"] }).notNull(),
  /** The WebAuthn user handle, random, base64url. */
  userHandle: text("user_handle").notNull().unique(),
  createdAt: text("created_at").notNull(),
});

export const passkeys = sqliteTable(
  "passkeys",
  {
    /** The credential ID, base64url. */
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    publicKey: blob("public_key", { mode: "buffer" }).notNull(),
    counter: integer("counter").notNull(),
    transports: text("transports", { mode: "json" }).$type<string[]>().notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
    /** The kind of device it was made on, for its owner to tell it apart; null when unknown. */
    device: text("device").$type<Device>(),
  },
  (table) => [index("passkeys_account_id").on(table.accountId)],
);

/**
 * The password of an account, one at most (docs/adr/0057): what checks the answer of the browser, which alone sees the
 * password. The salt and the costs are those of the copy of the account key it opens.
 */
export const passwords = sqliteTable("passwords", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  /** The account's name as a sign-in compares it (`comparedName`): one account only for a name that has a password. */
  comparedName: text("compared_name").notNull().unique(),
  /** The salt and the costs of Argon2id. */
  salt: text("salt").notNull(),
  t: integer("t").notNull(),
  m: integer("m").notNull(),
  p: integer("p").notNull(),
  /** `pitrus-sign-pub1...`: the public half of the key the browser derives from the password. */
  verifyingKey: text("verifying_key").notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * The secret of the TOTP codes asked after the password (docs/adr/0057), kept readable as the storage's secret key is
 * (docs/adr/0012): the server checks the codes alone. The API gives it once, when it is made.
 */
export const totpSecrets = sqliteTable("totp_secrets", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => passwords.accountId, { onDelete: "cascade" }),
  /** 160 bits, in base32. */
  secret: text("secret").notNull(),
  /** The last step of thirty seconds whose code was accepted: no code serves twice. */
  lastStep: integer("last_step").notNull(),
  createdAt: text("created_at").notNull(),
});

export const recoveryCodes = sqliteTable(
  "recovery_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
    usedAt: text("used_at"),
  },
  (table) => [index("recovery_codes_account_id").on(table.accountId)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    method: text("method", { enum: ["passkey", "password", "recovery_code", "registration"] }).notNull(),
    createdAt: text("created_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    /** Absolute end of the session, whatever its activity. */
    expiresAt: text("expires_at").notNull(),
    /**
     * For a session whose browser remembers the keys (docs/adr/0054): the public key that signs its requests, and the
     * server's half of the browser's vault, which opens nothing without the half that never leaves the browser.
     */
    browserKey: text("browser_key"),
    vaultHalf: text("vault_half"),
  },
  (table) => [index("sessions_account_id").on(table.accountId)],
);

/** A ceremony under way, of a passkey or of a password: its challenge and what it will create, used once. */
export const ceremonies = sqliteTable("ceremonies", {
  tokenHash: text("token_hash").primaryKey(),
  /** `unlock`: an administrator confirms with a passkey before receiving the sealed keys (docs/adr/0011). */
  kind: text("kind", {
    enum: [
      "setup",
      "invitation",
      "passkey",
      "sign_in",
      "unlock",
      // With a password (docs/adr/0057): an account created, its sign-in, then the code that ends it.
      "setup_password",
      "invitation_password",
      "password_sign_in",
      "totp_sign_in",
      // A confirmation by the password, a TOTP that comes with a new password, and one turned on or replaced.
      "unlock_password",
      "password",
      "totp",
    ],
  }).notNull(),
  challenge: text("challenge").notNull(),
  /** The account the ceremony registers a passkey for, or creates. */
  accountId: text("account_id"),
  accountName: text("account_name"),
  userHandle: text("user_handle"),
  invitationId: text("invitation_id"),
  /** The TOTP secret shown to the person, kept only once a code proves that their application holds it. */
  totpSecret: text("totp_secret"),
  expiresAt: text("expires_at").notNull(),
});

export const invitations = sqliteTable("invitations", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  createdBy: text("created_by").references(() => accounts.id, { onDelete: "set null" }),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  usedBy: text("used_by").references(() => accounts.id, { onDelete: "set null" }),
});

// The sealed keys (docs/adr/0011). The server keeps only public keys and sealed forms, which it cannot open: the
// browser seals and unseals.

/** The identity of the installation, made once: the sealed forms are bound to it (docs/adr/0011). */
export const installation = sqliteTable("installation", {
  /** A single row. */
  id: integer("id").primaryKey(),
  /** 128 random bits, base64url. Not a secret. */
  installationId: text("installation_id").notNull(),
  /**
   * What the salts of the names that have no password derive from (docs/adr/0057), so that such a name answers like the
   * others: made the first time it is needed.
   */
  nameSecret: text("name_secret"),
  createdAt: text("created_at").notNull(),
});

/** The account key of an administrator: a hybrid key pair, whose public key the secrets are sealed to. */
export const accountKeys = sqliteTable("account_keys", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  /** `age1pq1...`. */
  publicKey: text("public_key").notNull(),
  createdAt: text("created_at").notNull(),
  /**
   * When a holder of the master key first sealed a secret to this key knowingly: its owner proving they hold the
   * master key, or another administrator who checked its fingerprint. Until then, no secret is sealed to it but by a
   * share that confirms it.
   */
  confirmedAt: text("confirmed_at"),
  confirmedBy: text("confirmed_by").references(() => accounts.id, { onDelete: "set null" }),
  /** When the key replaced an earlier one of the same account, which the other administrators are told. */
  replacedAt: text("replaced_at"),
});

/**
 * A sealed copy of an account's private key, one per way of unlocking it: each passkey that gives a PRF output, and
 * the passphrase. Removing a passkey removes its copy.
 */
export const accountKeyCopies = sqliteTable(
  "account_key_copies",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accountKeys.accountId, { onDelete: "cascade" }),
    /** The credential ID of the passkey, or `passphrase`. */
    protectorId: text("protector_id").notNull(),
    protector: text("protector", { enum: ["passkey", "passphrase"] }).notNull(),
    passkeyId: text("passkey_id").references(() => passkeys.id, { onDelete: "cascade" }),
    /** The sealed copy, in the text format of docs/adr/0011: opaque to the server. */
    sealed: text("sealed").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.protectorId] })],
);

/** The master key of the installation: its public key, and whether Pitrus keeps its private key sealed. */
export const masterKey = sqliteTable("master_key", {
  /** A single row. */
  id: integer("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  /** The verifying key of the certification key derived from the master key, `pitrus-sign-pub1...` (docs/adr/0009). */
  certificationKey: text("certification_key").notNull(),
  kept: integer("kept", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * A secret sealed to the account key of one administrator: the master private key, or the platform API key. Each
 * administrator who can unlock it has a copy.
 */
export const sealedSecrets = sqliteTable(
  "sealed_secrets",
  {
    secret: text("secret", { enum: ["master_key", "platform_key"] }).notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accountKeys.accountId, { onDelete: "cascade" }),
    /** An age file, armored, encrypted to the account's hybrid public key. */
    sealed: text("sealed").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.secret, table.accountId] })],
);

/**
 * The settings of the installation, one row per group, as JSON checked by settings.ts. The storage access keys and
 * the address of the alert channel are secrets: the API never sends them back, and nothing logs them.
 */
export const settings = sqliteTable("settings", {
  name: text("name", { enum: ["platform_access", "storage", "alert_channel", "key_opening"] }).primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
  updatedAt: text("updated_at").notNull(),
});

// The registry of agents and protected databases (docs/adr/0027): what Pitrus installed and protects, from which
// each procedure computes an agent's definition again. No secret but the heartbeat address, write-only.

/** An agent Pitrus installed: one per server, while it is not retired. */
export const agents = sqliteTable(
  "agents",
  {
    /** The agent's identifier in the repository, its folder there. */
    id: text("id").primaryKey(),
    /** The name of its service on the platform. */
    resourceName: text("resource_name").notNull(),
    /** The platform's reference to its server, and the server's name as the platform shows it. */
    serverRef: text("server_ref").notNull(),
    serverName: text("server_name").notNull(),
    /** The platform's reference to the place its service is in, if Pitrus chose one. */
    placeRef: text("place_ref"),
    /** `pitrus-sign-pub1...`, certified by the certification key: the server reads the agent's state with it. */
    verifyingKey: text("verifying_key").notNull(),
    /** The agent image, with its tag. */
    image: text("image").notNull(),
    /** Where the agent sends its heartbeat: a secret, like the webhook address (docs/adr/0012), never sent back. */
    heartbeatUrl: text("heartbeat_url"),
    /**
     * The agent's own key of the object storage, limited to its folder (docs/adr/0035), written in its settings instead
     * of the interface's: its identifier, shown, and its secret, kept like the storage's (docs/adr/0012), never sent
     * back. Both or neither.
     */
    storageAccessKeyId: text("storage_access_key_id"),
    storageSecretKey: text("storage_secret_key"),
    /** Installing until its installation finishes; retired once a new agent took over, kept for its chains. */
    state: text("state", { enum: ["installing", "installed", "retired"] }).notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("agents_server_ref")
      .on(table.serverRef)
      .where(sql`state <> 'retired'`),
    uniqueIndex("agents_resource_name")
      .on(table.resourceName)
      .where(sql`state <> 'retired'`),
  ],
);

/**
 * The signing key of an agent sealed to the account key of one administrator (docs/adr/0027): each administrator
 * who can unlock it has a copy, shared as the platform API key is.
 */
export const sealedSigningKeys = sqliteTable(
  "sealed_signing_keys",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accountKeys.accountId, { onDelete: "cascade" }),
    /** An age file encrypted to the account's hybrid public key, labeled with the agent (sealed-secrets.ts). */
    sealed: text("sealed").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.accountId] }),
    index("sealed_signing_keys_account_id").on(table.accountId),
  ],
);

/**
 * The signing key of an agent sealed to the master key (docs/adr/0057), once, for whoever holds nothing but the rescue
 * file: never replaced. An agent installed before this copy existed gets its own the next time a browser opens its key.
 */
export const rescuedSigningKeys = sqliteTable("rescued_signing_keys", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  /** An age file encrypted to the master key, labeled with the agent (sealed-secrets.ts). */
  sealed: text("sealed").notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * A database Pitrus protects, or protected: a row is never deleted, so that its chains keep their name. Protecting a
 * database again gives it a new row and a new identifier, once the agent released the old one.
 */
export const protectedDatabases = sqliteTable(
  "protected_databases",
  {
    /** The database's identifier in the repository. */
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    /** The platform's reference to the database, and its name as the person knows it. */
    platformRef: text("platform_ref").notNull(),
    name: text("name").notNull(),
    /**
     * Where the platform shows it, from the widest group to the narrowest, as last read (docs/adr/0055): what tells
     * databases of the same name apart. `null` until a session reads it, and in manual mode.
     */
    place: text("place", { mode: "json" }).$type<string[]>(),
    /** The neutral name of its engine, and the version the person confirmed, which the first job checks. */
    engine: text("engine").notNull(),
    version: text("version").notNull(),
    /** How the agent reaches it, in the platform's network. */
    host: text("host").notNull(),
    port: integer("port").notNull(),
    /** The replication user, and the generation its password is derived with (docs/adr/0027). */
    replicationUser: text("replication_user").notNull(),
    passwordGeneration: integer("password_generation").notNull(),
    state: text("state", { enum: ["activating", "protected", "deactivating", "abandoned"] }).notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("protected_databases_agent_id").on(table.agentId),
    uniqueIndex("protected_databases_platform_ref")
      .on(table.platformRef)
      .where(sql`state <> 'abandoned'`),
  ],
);

/**
 * The kept duration of a database's own (docs/adr/0063), shorter than the general one, attached to the folder of its
 * backups rather than to its row above: it holds for the backups left there once the database is deactivated, or its
 * row gone with a protection cleaned up. Empty until a person sets one. `keepDays` is null once the database follows
 * the general duration again. `platformRef`: what a new protection of the same database takes it from.
 */
export const databaseRetention = sqliteTable(
  "database_retention",
  {
    agentId: text("agent_id").notNull(),
    databaseId: text("database_id").notNull(),
    platformRef: text("platform_ref").notNull(),
    keepDays: integer("keep_days"),
    /** Pitrus deletes nothing of the database in the 24 hours that follow. */
    changedAt: text("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.databaseId] }),
    index("database_retention_platform_ref").on(table.platformRef),
  ],
);

/**
 * The procedures Pitrus carries out on an agent and its databases (docs/adr/0016, 0027, 0033): what their plan is
 * computed from and the shell's cursor, neither holding a secret. One unfinished procedure at a time per agent among
 * those that deploy it, since two would each deploy the agent with settings that lose the other's; a restore, the
 * check of a copy back and the discard of a restored copy never deploy it, and run beside them, but for the discard of
 * the working database a repoint made of a copy, which the agent abandons first (docs/adr/0037).
 */
export const procedures = sqliteTable(
  "procedures",
  {
    /** The procedure's identifier, owner of the names of what it creates. */
    id: text("id").primaryKey(),
    kind: text("kind", {
      enum: [
        "install-agent",
        "update-agent",
        "activate",
        "deactivate",
        "restore",
        "discard",
        "copy-back-check",
        "copy-back",
        "repoint",
      ],
    }).notNull(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    databaseId: text("database_id").references(() => protectedDatabases.id),
    /** What the plan is computed from, but the secrets, which the session hands over (`ProcedureInput`). */
    input: text("input", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /** The shell's lasting cursor (`ProcedureProgress`), once the procedure has run. */
    progress: text("progress", { mode: "json" }).$type<Record<string, unknown>>(),
    /** Where it stands, for the screens and for the rule of one unfinished procedure per agent. */
    state: text("state", {
      enum: [
        "ready",
        "running",
        "waiting",
        "unconfirmed",
        "blocked",
        "awaiting-person",
        "interrupted",
        "finished",
        "cleaning-up",
        "cleaned-up",
      ],
    }).notNull(),
    /** What the last run came to: the step, a reason, notices, a job's task states. No secret. */
    detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>(),
    /** In manual mode, what the person reported of each step, by phase and step. No secret. */
    answers: text("answers", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    createdBy: text("created_by").references(() => accounts.id, { onDelete: "set null" }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /**
     * When it finished, or its clean-up did, for the screens to tell how long it took; absent while it is unfinished,
     * and for a procedure that ended before the column was added.
     */
    finishedAt: text("finished_at"),
  },
  (table) => [
    uniqueIndex("procedures_agent_unfinished")
      .on(table.agentId)
      .where(
        sql`state NOT IN ('finished', 'cleaned-up') AND kind NOT IN ('restore', 'copy-back-check') AND (kind <> 'discard' OR json_extract(input, '$.working') = 1)`,
      ),
  ],
);

/**
 * A copy a restore created next to a protected database (docs/adr/0033): its name on the platform, the minute it
 * restores, its summary once restored, and until when Pitrus proposes to keep it. Nothing deletes it but a discard the
 * person confirms. A row is kept once the copy is discarded, for the screens to say what became of it.
 */
export const restoredDatabases = sqliteTable(
  "restored_databases",
  {
    /** The identifier of the restore that creates it, owner of its name. */
    id: text("id")
      .primaryKey()
      .references(() => procedures.id),
    /** The protected database it restores. */
    databaseId: text("database_id")
      .notNull()
      .references(() => protectedDatabases.id),
    /** Its name on the platform, and the platform's reference to it once created. */
    name: text("name").notNull(),
    platformRef: text("platform_ref"),
    /** The minute it restores to, in UTC. */
    target: text("target").notNull(),
    /** The image it was asked to run, in place of the original's. */
    image: text("image"),
    /**
     * Restoring while its restore runs, restored once it finished, discarding while a discard runs, discarded once the
     * copy is gone: discarded, or cleaned up with its restore. Repointing while a repoint makes it the database the
     * applications use, and working once it did: a protected database of its own then (docs/adr/0037).
     */
    state: text("state", {
      enum: ["restoring", "restored", "repointing", "working", "discarding", "discarded"],
    }).notNull(),
    /** What the restore's last task printed, read (`RestoreSummary`): names and counts, no secret. */
    summary: text("summary", { mode: "json" }).$type<Record<string, unknown>>(),
    /** Until when Pitrus proposes to keep it, in case the person regrets the restore: it deletes nothing by itself. */
    keepUntil: text("keep_until"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("restored_databases_database_id").on(table.databaseId)],
);
/**
 * What the monitoring keeps between its rounds, one row per group, as JSON checked by monitoring.service.ts: what the
 * last verification of the repository saw, the agents retired, when each failure last alerted, whether each
 * protected database could still be restored when the platform was last read, and when the interface saw each agent's
 * state change (docs/adr/0023-monitoring.md). And what the retention keeps, checked by retention.service.ts: the last
 * check of the storage's key and of the bucket's settings, the chains Pitrus deleted, and its last run
 * (docs/adr/0035). No secret: keys of the repository, identifiers and times only.
 */
export const monitoring = sqliteTable("monitoring", {
  name: text("name", {
    enum: [
      "progress",
      "retired_agents",
      "alerts_sent",
      "readiness",
      "state_sightings",
      "storage_inspection",
      "retention_deleted",
      "retention_state",
      "alerts_since",
      "retention_rules",
      "retention_watch",
    ],
  }).primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Kept when an account goes: the name of the account is copied into each entry. */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    action: text("action").notNull(),
    accountId: text("account_id"),
    accountName: text("account_name"),
    ipAddress: text("ip_address"),
    details: text("details", { mode: "json" }).$type<AuditDetails>().notNull(),
  },
  // The filters of the audit log, by person and by kind of action, read the newest first.
  (table) => [
    index("audit_log_account_id").on(table.accountId, table.id),
    index("audit_log_action").on(table.action, table.id),
  ],
);

/**
 * The backups of the tool data (docs/adr/0032), a single row: the interface signing key, which signs them, its
 * certificate, and what the server keeps of its backups between two looks. The signing key is a secret kept in clear,
 * as the storage secret key (docs/adr/0012): the server signs alone, at night. The API never gives it back.
 */
export const toolBackup = sqliteTable("tool_backup", {
  /** A single row. */
  id: integer("id").primaryKey(),
  /** The identifier of the interface signing key: the folder of its backups under `interface/`. */
  interfaceId: text("interface_id").notNull(),
  /** `PITRUS-SIGN-SECRET-1...`. */
  signingKey: text("signing_key").notNull(),
  /** `pitrus-sign-pub1...`. */
  verifyingKey: text("verifying_key").notNull(),
  /** The certificate signed by the certification key, as stored in the repository; empty until a browser makes it. */
  certificate: text("certificate"),
  /** When the last backup that succeeded started, and its identifier. */
  lastSuccessAt: text("last_success_at"),
  lastBackup: text("last_backup"),
  /** The last entry of the audit log the last backup that succeeded holds: a later change asks for another one. */
  coveredAuditId: integer("covered_audit_id"),
  /** When the last attempt started. */
  lastAttemptAt: text("last_attempt_at"),
  /** When the first attempt that failed after the last success started; empty while backups succeed. */
  failingSince: text("failing_since"),
  /** Why the last attempt failed, as a neutral word: never an error's message. */
  failure: text("failure", { enum: ["storage", "refused", "other", "uncertified"] }),
  /** When the failure last alerted. */
  alertedAt: text("alerted_at"),
  /**
   * When retention last deleted what it lets go, or, when the bucket's rules delete, when the storage was last looked
   * at for the backups they expired, which leave the journal: once a day at most.
   */
  prunedAt: text("pruned_at"),
  createdAt: text("created_at").notNull(),
});

/**
 * The journal of the tool backups (docs/adr/0032, amended on 21/12/2026): each attempt of this installation, when it
 * started, why, what came of it and the size of what it stored. The entry of a stored backup stays as long as its
 * backup does: it goes when Pitrus's retention deletes it, or when a look at the storage finds it expired under the
 * bucket's rules; a failure goes once no older backup is kept. While nothing is deleted, nothing goes.
 */
export const toolBackupJournal = sqliteTable(
  "tool_backup_journal",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** When the attempt started. */
    at: text("at").notNull(),
    /** The interface whose key signed it: the folder of its backup. */
    interfaceId: text("interface_id").notNull(),
    /** Why it ran: the first one, the daily one, after a change of the audit log, again after a failure, before an upgrade, or on demand. */
    reason: text("reason", {
      enum: ["first", "daily", "change", "retry", "before-upgrade", "demand"],
    }).notNull(),
    outcome: text("outcome", { enum: ["stored", "failed"] }).notNull(),
    /** Why it failed, as a neutral word. */
    failure: text("failure", { enum: ["storage", "refused", "other", "uncertified"] }),
    /** The identifier of the backup stored, and its size in the storage, in bytes. */
    backup: text("backup"),
    size: integer("size"),
  },
  (table) => [index("tool_backup_journal_at").on(table.at)],
);
