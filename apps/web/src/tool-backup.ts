// The tool backups from the browser (docs/adr/0032): their state, a backup on demand, the certificate of the interface
// key, which only the master key makes, and the restore of the tool data on a new installation. The master key stays
// in this page: the server receives the certificate, and for a restore the key of the one backup chosen.

import {
  ageStreamEncryption,
  certifyInterface,
  deriveCertificationKey,
  interfaceId,
  parseVerifyingKey,
  type PrivateKey,
  retireInterface,
  unsealToolBackupKey,
} from "@pitrus/core";

import { ApiFailure, request, type StorageSettings } from "./api.js";

/** What the overview shows of the tool backups. Times in UTC. */
export interface ToolBackupStatus {
  /** What the backups wait for. */
  readonly missing: readonly ("storage" | "master-key" | "certificate")[];
  readonly interface: string;
  readonly verifyingKey: string;
  readonly certified: boolean;
  readonly lastSuccessAt: string | null;
  readonly lastBackup: string | null;
  readonly lastAttemptAt: string | null;
  readonly failingSince: string | null;
  readonly failure: "storage" | "refused" | "other" | "uncertified" | null;
  readonly nextAt: string | null;
  readonly running: boolean;
  readonly beforeUpgradePending: boolean;
  /** The size of the last backup stored, in bytes, as the journal keeps it. */
  readonly size?: number | null;
}

/** An attempt of the journal of the tool backups. Times in UTC. */
export interface ToolBackupAttempt {
  readonly at: string;
  readonly reason: "first" | "daily" | "change" | "retry" | "before-upgrade" | "demand";
  readonly outcome: "stored" | "failed";
  readonly failure: ToolBackupStatus["failure"];
  readonly size: number | null;
}

/** A tool backup found in the storage, as the restore offers it. */
export interface RestorableBackup {
  readonly interface: string;
  readonly backup: string;
  readonly created: string;
  readonly schema: string;
  /** Whether this version of Pitrus can read it: a later version made it otherwise. */
  readonly readable: boolean;
  readonly sealedKey: string;
}

export interface RestoreCandidates {
  readonly backups: readonly RestorableBackup[];
  readonly refused: number;
  readonly newInterface: { readonly interface: string; readonly verifyingKey: string };
}

/**
 * The storage as the restore takes it: all of it, since this installation has none yet, but for who deletes old
 * backups, which comes back with the settings restored.
 */
export type RestoreStorage = Omit<StorageSettings, "retention" | "keepDays"> & { readonly secretAccessKey: string };

export const toolBackupApi = {
  status: () => request<ToolBackupStatus>("GET", "/api/tool-backup"),
  journal: () => request<{ attempts: ToolBackupAttempt[] }>("GET", "/api/tool-backup/journal"),
  run: () =>
    request<{ outcome: "stored" | "failed" | "not-configured"; status: ToolBackupStatus }>(
      "POST",
      "/api/tool-backup/run",
      {},
    ),
};

/** The certificate of an interface key, signed by the certification key the master key derives, as text. */
function certificate(id: string, verifyingKey: string, masterKey: PrivateKey): string {
  const document = certifyInterface(
    { interface: interfaceId(id), signingKey: parseVerifyingKey(verifyingKey), issued: new Date() },
    deriveCertificationKey(masterKey),
  );
  return new TextDecoder().decode(document);
}

/** Certifies the interface key of this installation with the master key, so that its backups can begin. */
export async function certifyThisInterface(masterKey: PrivateKey): Promise<void> {
  const status = await toolBackupApi.status();
  await request<undefined>("POST", "/api/tool-backup/certificate", {
    certificate: certificate(status.interface, status.verifyingKey, masterKey),
  });
}

/** The tool backups of the storage that the master key certified, newest first. */
export function findToolBackups(
  setupToken: string,
  storage: RestoreStorage,
  masterKey: PrivateKey,
): Promise<RestoreCandidates> {
  return request<RestoreCandidates>("POST", "/api/setup/restore/backups", {
    setupToken,
    storage,
    certificationKey: deriveCertificationKey(masterKey).verifyingKey,
  });
}

/**
 * Restores one backup: opens its key with the master key, certifies the new interface key the listing gave, retires
 * the interface that made the backup at the backup's time, since its key may have been lost with its server, and sends
 * the three. The server replaces its tool data at once.
 */
export async function restoreToolBackup(
  setupToken: string,
  storage: RestoreStorage,
  masterKey: PrivateKey,
  candidates: RestoreCandidates,
  chosen: RestorableBackup,
): Promise<{ backup: string; created: string }> {
  const sealed = Uint8Array.from(atob(chosen.sealedKey), (character) => character.charCodeAt(0));
  const backupKey = await unsealToolBackupKey(ageStreamEncryption, sealed, masterKey).catch(() => {
    throw new ApiFailure("tool_backup_refused");
  });
  return request("POST", "/api/setup/restore", {
    setupToken,
    storage,
    certificationKey: deriveCertificationKey(masterKey).verifyingKey,
    interface: chosen.interface,
    backup: chosen.backup,
    backupKey: backupKey.reveal(),
    certificate: certificate(candidates.newInterface.interface, candidates.newInterface.verifyingKey, masterKey),
    retirement: new TextDecoder().decode(
      retireInterface(
        { interface: interfaceId(chosen.interface), retired: new Date(chosen.created), issued: new Date() },
        deriveCertificationKey(masterKey),
      ),
    ),
  });
}
