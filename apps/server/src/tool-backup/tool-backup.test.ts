import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  ageStreamEncryption,
  type AlertRequest,
  certifyInterface,
  deriveCertificationKey,
  interfaceId,
  type KeyPair,
  type OutboundRule,
  interfaceCertificateKey,
  interfaceRetirementKey,
  listToolBackups,
  openToolBackup,
  parseVerifyingKey,
  RepositoryError,
  retireInterface,
  SigningKey,
  STORAGE_TRIAL_KEY,
  storeInterfaceRetirement,
  toolBackupIdAt,
  toolBackupKeys,
  unsealToolBackupKey,
} from "@pitrus/core";
import { MemoryObjectStorage } from "@pitrus/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { code, createAccountKey, createMasterKey, firstAdmin, unlock, type Admin } from "../keys/keys.test-support.js";
import type { MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { app, auditRows, clock, get, post, seedAccount, startServerWith, stopServer } from "../server.test-support.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { SettingsService } from "../settings/settings.service.js";
import { type ToolBackupStatus, ToolBackupService } from "./tool-backup.service.js";
import { BEFORE_UPGRADE_FILE, privateFolder, snapshot } from "./tool-data-file.js";

// The backups of the tool data through the server (docs/adr/0032): the certificate of the interface key, when a backup
// is made, what it holds, its failures and their alert, and retention, against a storage in memory and a channel that
// records what it is sent. The restore has its own file (restore.test.ts).

const ALERT_URL = "https://alerts.invalid/hook/secret-token-of-the-channel";
const ACTOR = { account: { id: "account-test", name: "Test" }, ipAddress: "127.0.0.1" };

/** The storage of the tests: `fails` refuses every write; `damages` stores something else under the given key. */
const storage = {
  current: new MemoryObjectStorage(),
  fails: false,
  damages: undefined as string | undefined,
  deleted: 0,
};
const sent: { url: string; request: AlertRequest }[] = [];
/** The rules of outbound addresses the service gave its ports. */
const rules: { storage: OutboundRule[]; send: OutboundRule[] } = { storage: [], send: [] };
const ports: MonitoringPorts = {
  inspect: (_access, _rule, now) => Promise.resolve({ checkedAt: now }),
  storage: (_, rule) => {
    rules.storage.push(rule);
    return {
      put: (key, content) => {
        if (storage.fails) return Promise.reject(new Error("The storage is unreachable."));
        return storage.current.put(key, key === storage.damages ? new TextEncoder().encode("damaged") : content);
      },
      get: (key) => storage.current.get(key),
      stat: (key) => storage.current.stat(key),
      list: (prefix) => storage.current.list(prefix),
      delete: (key) => {
        storage.deleted++;
        return storage.current.delete(key);
      },
    };
  },
  send: (url, request, rule) => {
    rules.send.push(rule);
    sent.push({ url: url.reveal(), request });
    return Promise.resolve();
  },
  engine: () => undefined,
};

let admin: Admin;
let master: KeyPair;

beforeEach(async () => {
  storage.current = new MemoryObjectStorage();
  storage.fails = false;
  storage.damages = undefined;
  storage.deleted = 0;
  sent.length = 0;
  rules.storage.length = 0;
  rules.send.length = 0;
  await startServerWith(ports);
  admin = await firstAdmin();
  master = await createMasterKey(admin, await createAccountKey(admin));
});
afterEach(stopServer);

function service(): ToolBackupService {
  return app.get(ToolBackupService);
}

async function configure(
  retention: "lifecycle_rules" | "pitrus_deletes" | "keep_everything" = "lifecycle_rules",
): Promise<void> {
  const settings = app.get(SettingsService);
  await settings.setStorage(ACTOR, {
    endpoint: "https://storage.invalid",
    region: "test",
    bucket: "bucket",
    prefix: "pitrus",
    pathStyle: true,
    accessKeyId: "access",
    secretAccessKey: "secret-key-of-the-storage",
    retention,
  });
  await settings.setAlertChannel(ACTOR, { format: "json", url: ALERT_URL });
}

/** What the overview shows: through the service, since the clock of the tests outlasts sessions. */
function status(): Promise<ToolBackupStatus> {
  return Promise.resolve(service().status());
}

/** The certificate a browser makes with the master key, for the interface key the server shows. */
async function certificate(key = master): Promise<string> {
  const shown = await status();
  return new TextDecoder().decode(
    certifyInterface(
      {
        interface: interfaceId(shown.interface),
        signingKey: parseVerifyingKey(shown.verifyingKey),
        issued: clock.now(),
      },
      deriveCertificationKey(key.privateKey),
    ),
  );
}

async function certify(): Promise<void> {
  const response = await admin.browser.post("/api/tool-backup/certificate", { certificate: await certificate() });
  expect(response.status).toBe(204);
}

async function stored() {
  return listToolBackups(storage.current, deriveCertificationKey(master.privateKey).verifyingKey);
}

const minutes = (count: number) => count * 60_000;

describe("the certificate of the interface key", () => {
  it("is waited for, with the storage, before any backup", async () => {
    expect((await status()).missing).toEqual(["storage", "certificate"]);
    await configure();
    await service().look();
    expect(storage.current.keys()).toEqual([STORAGE_TRIAL_KEY]);
    expect((await status()).nextAt).toBeNull();
  });

  it("is taken only when the installation's certification key signs it, for the current key", async () => {
    const other = await ageStreamEncryption.generateKeyPair();
    const refused = await admin.browser.post("/api/tool-backup/certificate", { certificate: await certificate(other) });
    expect(refused.status).toBe(400);
    expect(await code(refused)).toBe("certificate_refused");
    const garbled = await admin.browser.post("/api/tool-backup/certificate", { certificate: "not a document" });
    expect(await code(garbled)).toBe("certificate_refused");
    // Signed by this installation's master key, for this interface, but for another key than the server's.
    const shown = await status();
    const otherKey = new TextDecoder().decode(
      certifyInterface(
        {
          interface: interfaceId(shown.interface),
          signingKey: SigningKey.generate().verifyingKey,
          issued: clock.now(),
        },
        deriveCertificationKey(master.privateKey),
      ),
    );
    const forAnotherKey = await admin.browser.post("/api/tool-backup/certificate", { certificate: otherKey });
    expect(await code(forAnotherKey)).toBe("certificate_refused");
    expect((await status()).certified).toBe(false);
    await certify();
    expect((await status()).certified).toBe(true);
    const audit = app.get<Database>(DATABASE).$client.prepare("SELECT action FROM audit_log").all();
    expect(audit.map((row) => row.action)).toContain("tool_backup_certified");
  });

  it("left missing once the storage and the master key are set alerts as backups that fail, after the same delay", async () => {
    await configure();
    await service().look();
    expect(await status()).toMatchObject({ missing: ["certificate"], failure: "uncertified" });
    expect((await status()).failingSince).toBe(clock.now().toISOString());
    clock.advance(minutes(14));
    await service().look();
    expect(sent).toEqual([]);
    clock.advance(minutes(1));
    await service().look();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.body).toContain("tool-backup-failing");

    await certify();
    expect(await status()).toMatchObject({ missing: [], failure: null, failingSince: null });
    await service().look();
    expect((await stored()).backups).toHaveLength(1);
  });

  it("is shown to the signed in only", async () => {
    expect((await admin.browser.get("/api/tool-backup")).status).toBe(200);
    expect((await get("/api/tool-backup")).status).toBe(401);
  });
});

describe("a tool backup", () => {
  beforeEach(async () => {
    await configure();
    await certify();
  });

  it("holds the whole tool data, encrypted for the master key, signed by the certified interface key", async () => {
    await service().look();
    const listing = await stored();
    expect(listing.backups).toHaveLength(1);
    expect(listing.issues).toEqual([]);
    const manifest = listing.backups[0]?.manifest;
    if (manifest === undefined) throw new Error("No backup.");
    expect(manifest.schema).toMatch(/^\d{14}_/);
    const keys = toolBackupKeys(manifest.interface, manifest.backup);
    const backupKey = await unsealToolBackupKey(
      ageStreamEncryption,
      storage.current.bytes(keys.key) ?? new Uint8Array(),
      master.privateKey,
    );
    const plaintext = await openToolBackup(storage.current, ageStreamEncryption, manifest, backupKey);
    const file = Buffer.from(await new Response(plaintext).arrayBuffer());
    expect(file.subarray(0, 15).toString()).toBe("SQLite format 3");
    // The S3 key and the alert address are in the tool data in clear (docs/adr/0012): never in the storage.
    for (const key of storage.current.keys()) {
      const bytes = Buffer.from(storage.current.bytes(key) ?? new Uint8Array());
      expect(bytes.includes("secret-key-of-the-storage")).toBe(false);
      expect(bytes.includes("secret-token-of-the-channel")).toBe(false);
    }
    const shown = await status();
    expect(shown.lastBackup).toBe(manifest.backup);
    expect(shown.failure).toBeNull();
    expect(shown.nextAt).toBe(new Date(clock.now().getTime() + 24 * 3_600_000).toISOString());
  });

  it("is made after a change, not after a sign-in, and once a day", async () => {
    await service().look();
    clock.advance(minutes(1));
    await admin.browser.post("/api/sign-out");
    await service().look();
    expect((await stored()).backups).toHaveLength(1);

    await app.get(SettingsService).setAlertChannel(ACTOR, { format: "slack", url: ALERT_URL });
    clock.advance(minutes(1));
    await service().look();
    expect((await stored()).backups).toHaveLength(2);

    clock.advance(24 * 3_600_000 - minutes(1));
    await service().look();
    expect((await stored()).backups).toHaveLength(2);
    clock.advance(minutes(1));
    await service().look();
    expect((await stored()).backups).toHaveLength(3);
  });

  it("is not made after the keys are unlocked, which changes nothing kept", async () => {
    await service().look();
    clock.advance(minutes(1));
    expect((await unlock(admin)).status).toBe(200);
    expect(auditRows().map((row) => row.action)).toContain("keys_unlocked");
    await service().look();
    expect((await stored()).backups).toHaveLength(1);
  });

  it("is made after a sign-in with a recovery code, which spends the code", async () => {
    await service().look();
    const codes = seedAccount("bob");
    clock.advance(minutes(1));
    await service().look();
    expect((await stored()).backups).toHaveLength(1);
    const signedIn = await post("/api/sign-in/recovery-code", { codes: [codes[0]] });
    expect(signedIn.status).toBe(200);
    clock.advance(minutes(1));
    await service().look();
    expect((await stored()).backups).toHaveLength(2);
  });

  it("of the tool data as it was before an upgrade is stored first, then the tool data of now", async () => {
    const kept = join(privateFolder(":memory:"), BEFORE_UPGRADE_FILE);
    const copy = snapshot(app.get<Database>(DATABASE).$client, privateFolder(":memory:"), "test");
    renameSync(copy, kept);
    expect((await status()).beforeUpgradePending).toBe(true);
    await service().look();
    expect(existsSync(kept)).toBe(false);
    expect((await stored()).backups).toHaveLength(1);
    expect((await status()).lastBackup).toBeNull();
    clock.advance(minutes(1));
    await service().look();
    expect((await stored()).backups).toHaveLength(2);
    expect((await status()).lastBackup).not.toBeNull();
  });

  it("is made on demand", async () => {
    const response = await admin.browser.post("/api/tool-backup/run");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "stored", status: { failure: null } });
    expect((await stored()).backups).toHaveLength(1);
  });

  it("that fails is tried again after five minutes, and alerts after fifteen, then every six hours", async () => {
    storage.fails = true;
    await service().look();
    expect((await status()).failure).toBe("other");
    clock.advance(minutes(4));
    await service().look();
    expect((await status()).lastAttemptAt).toBe(new Date(clock.now().getTime() - minutes(4)).toISOString());
    clock.advance(minutes(1));
    await service().look();
    expect((await status()).lastAttemptAt).toBe(clock.now().toISOString());
    expect(sent).toEqual([]);

    clock.advance(minutes(10));
    await service().look();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.body).toContain("tool-backup-failing");
    expect(JSON.stringify(sent[0]?.request)).not.toContain("secret-key-of-the-storage");
    clock.advance(minutes(5));
    await service().look();
    expect(sent).toHaveLength(1);
    clock.advance(6 * 3_600_000);
    await service().look();
    expect(sent).toHaveLength(2);

    storage.fails = false;
    clock.advance(minutes(5));
    await service().look();
    const shown = await status();
    expect(shown.failure).toBeNull();
    expect(shown.failingSince).toBeNull();
    expect((await stored()).backups).toHaveLength(1);
  });
});

describe("the copies of the tool data in clear", () => {
  it("left by a crash are deleted when the server starts, the copy kept before an upgrade kept", async () => {
    await stopServer();
    const folder = privateFolder(":memory:");
    writeFileSync(join(folder, "snapshot-1-1766224800000.sqlite"), "the tool data in clear");
    writeFileSync(join(folder, "restore-1766224800000.sqlite"), "the tool data in clear");
    writeFileSync(join(folder, BEFORE_UPGRADE_FILE), "the tool data before an upgrade");
    await startServerWith(ports);
    expect(readdirSync(folder)).toEqual([BEFORE_UPGRADE_FILE]);
    rmSync(join(folder, BEFORE_UPGRADE_FILE));
  });
});

describe("the outbound addresses", () => {
  it("are reached under the server's rule: the storage of the backups, and the alert channel", async () => {
    await configure();
    await certify();
    storage.fails = true;
    for (let look = 0; look < 4; look++) {
      await service().look();
      clock.advance(minutes(5));
    }
    expect(sent).toHaveLength(1);
    const rule = app.get(OutboundAddresses).rule;
    expect(rule.allowLoopback).toBe(false);
    expect(rules.storage.length).toBeGreaterThan(0);
    expect(rules.send).toHaveLength(1);
    for (const given of [...rules.storage, ...rules.send]) expect(given).toEqual(rule);
  });
});

describe("an interface retired by a restore elsewhere", () => {
  beforeEach(async () => {
    await configure();
    await certify();
  });

  /** What a restore of the backup made now, on another installation, leaves in the bucket. */
  async function restoredElsewhere(): Promise<{ retired: string; backup: string }> {
    const made = await service().backUp();
    if (made.status !== "stored") throw new Error("No backup.");
    const retired = (await status()).interface;
    const certificationKey = deriveCertificationKey(master.privateKey);
    const document = retireInterface(
      { interface: interfaceId(retired), retired: clock.now(), issued: clock.now() },
      certificationKey,
    );
    await storeInterfaceRetirement(storage.current, document, certificationKey.verifyingKey, interfaceId(retired));
    clock.advance(minutes(1));
    return { retired, backup: made.backup };
  }

  it("makes itself a new key that waits for the master key, alerts, and backs up again once certified", async () => {
    const { retired, backup } = await restoredElsewhere();
    expect(await service().backUp()).toEqual({ status: "failed", failure: "uncertified" });
    const shown = await status();
    expect(shown.interface).not.toBe(retired);
    expect(shown).toMatchObject({ certified: false, missing: ["certificate"], failure: "uncertified" });
    expect(auditRows().filter((row) => row.action === "tool_backup_rekeyed")).toMatchObject([
      { details: { retired, interface: shown.interface } },
    ]);

    // Without the master key the new key stays uncertified: backups fail, and the same alert says so.
    clock.advance(minutes(15));
    await service().look();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.body).toContain("tool-backup-failing");

    await certify();
    const again = await service().backUp();
    expect(again.status).toBe("stored");
    const listing = await stored();
    expect(listing.issues).toEqual([]);
    expect(listing.backups.map((found) => [found.manifest.interface, found.manifest.backup])).toEqual(
      expect.arrayContaining([
        [retired, backup],
        [shown.interface, again.status === "stored" ? again.backup : ""],
      ]),
    );
  });

  it("keeps its key when the retirement does not verify: the backups fail and alert", async () => {
    const shown = await status();
    await storage.current.put(interfaceRetirementKey(interfaceId(shown.interface)), new TextEncoder().encode("forged"));
    expect(await service().backUp()).toEqual({ status: "failed", failure: "refused" });
    expect((await status()).interface).toBe(shown.interface);
    expect(auditRows().filter((row) => row.action === "tool_backup_rekeyed")).toEqual([]);
  });
});

describe("the certificate in the bucket", () => {
  it("is written again when it was damaged, and a backup that would not be found fails and alerts", async () => {
    await configure();
    await certify();
    expect(await service().backUp()).toMatchObject({ status: "stored" });
    const certificateKey = `interface/${(await status()).interface}/certificate`;
    // Damaged in the bucket: the next backup puts it back, and the two are found again.
    storage.current.alter(certificateKey, () => new TextEncoder().encode("damaged"));
    expect((await stored()).backups).toEqual([]);
    clock.advance(minutes(1));
    expect(await service().backUp()).toMatchObject({ status: "stored" });
    expect((await stored()).backups).toHaveLength(2);

    // Damaged as soon as it is written: the backup is read back, would not be found, and fails as refused.
    storage.current.alter(certificateKey, () => new TextEncoder().encode("damaged"));
    storage.damages = certificateKey;
    clock.advance(minutes(1));
    expect(await service().backUp()).toEqual({ status: "failed", failure: "refused" });
    for (let look = 0; look < 3; look++) {
      clock.advance(minutes(5));
      await service().look();
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request.body).toContain("tool-backup-failing");
  });
});

describe("retention", () => {
  it("deletes nothing while the bucket's rules delete", async () => {
    await configure("lifecycle_rules");
    await certify();
    for (let day = 0; day < 33; day++) {
      await service().backUp();
      clock.advance(24 * 3_600_000);
    }
    expect((await stored()).backups).toHaveLength(33);
  }, 60_000);

  it("keeps the last day and one a day for thirty days when Pitrus deletes", async () => {
    await configure("pitrus_deletes");
    await certify();
    for (let hour = 0; hour < 34 * 24; hour += 8) {
      await service().backUp();
      clock.advance(8 * 3_600_000);
    }
    const listing = await stored();
    // The three of the last day, then one a day for thirty days, and nothing left half deleted.
    const created = listing.backups.map((found) => found.manifest.created);
    const newest = created[0]?.getTime() ?? 0;
    const older = created.filter((time) => newest - time.getTime() >= 24 * 3_600_000);
    expect(created.length - older.length).toBe(3);
    expect(new Set(older.map((time) => time.toISOString().slice(0, 10))).size).toBe(older.length);
    expect(older.length).toBeGreaterThanOrEqual(29);
    expect(newest - (created.at(-1)?.getTime() ?? 0)).toBeLessThanOrEqual(32 * 24 * 3_600_000);
    expect(listing.incomplete).toEqual([]);
    expect(listing.issues).toEqual([]);
  }, 60_000);
});

describe("retention of the backups cut short", () => {
  it("deletes its own older than a day, never a recent one, nor another interface's", async () => {
    await configure("pitrus_deletes");
    await certify();
    await service().backUp();
    clock.advance(25 * 3_600_000);
    const own = interfaceId((await status()).interface);
    const other = interfaceId("other-server");
    await storage.current.put(
      interfaceCertificateKey(other),
      certifyInterface(
        { interface: other, signingKey: SigningKey.generate().verifyingKey, issued: clock.now() },
        deriveCertificationKey(master.privateKey),
      ),
    );
    const cutShort = (id: typeof own, hoursAgo: number) => {
      const key = toolBackupKeys(id, toolBackupIdAt(new Date(clock.now().getTime() - hoursAgo * 3_600_000))).key;
      return storage.current.put(key, new Uint8Array([1])).then(() => key);
    };
    const ownOld = await cutShort(own, 48);
    const ownRecent = await cutShort(own, 1);
    const otherOld = await cutShort(other, 48);

    rules.storage.length = 0;
    expect(await service().backUp()).toMatchObject({ status: "stored" });
    expect(storage.deleted).toBeGreaterThan(0);
    // The backup and the retention after it each reach the storage under the server's rule of outbound addresses.
    expect(rules.storage).toEqual([app.get(OutboundAddresses).rule, app.get(OutboundAddresses).rule]);
    expect(storage.current.keys()).not.toContain(ownOld);
    expect(storage.current.keys()).toContain(ownRecent);
    expect(storage.current.keys()).toContain(otherOld);
  });
});

describe("retention after a change of mode", () => {
  it("deletes nothing in the 24 hours after Pitrus starts deleting, then once a day, never after a change", async () => {
    await configure("lifecycle_rules");
    await certify();
    for (let day = 0; day < 33; day++) {
      await service().backUp();
      clock.advance(24 * 3_600_000);
    }
    expect((await stored()).backups).toHaveLength(33);

    // The mode changes: the backups of every day are kept for 24 hours, through the changes that follow.
    await configure("pitrus_deletes");
    for (let hour = 0; hour < 24; hour += 2) {
      await app
        .get(SettingsService)
        .setAlertChannel(ACTOR, { format: hour % 4 === 0 ? "slack" : "json", url: ALERT_URL });
      await service().look();
      clock.advance(2 * 3_600_000);
    }
    expect(storage.deleted).toBe(0);
    expect((await stored()).backups).toHaveLength(33 + 12);

    // A day after the change, the first backup deletes what retention lets go.
    await service().backUp();
    const pruned = (await stored()).backups.length;
    expect(pruned).toBeLessThan(33 + 13);
    expect(storage.deleted).toBeGreaterThan(0);

    // Twelve hours later, backups of the day before have grown older than a day: a backup after a change leaves them.
    const deleted = storage.deleted;
    clock.advance(12 * 3_600_000);
    await app.get(SettingsService).setAlertChannel(ACTOR, { format: "slack", url: ALERT_URL });
    await service().look();
    expect(storage.deleted).toBe(deleted);
    expect((await stored()).backups).toHaveLength(pruned + 1);

    // A day after the last deletion, they go.
    clock.advance(12 * 3_600_000);
    await service().backUp();
    expect(storage.deleted).toBeGreaterThan(deleted);
  }, 60_000);
});

describe("the journal of the tool backups", () => {
  /** The attempts the journal keeps, as the overview reads them. */
  function journal() {
    return service().journal(new Date(0));
  }

  it("keeps each attempt, why it ran, what came of it and the size stored, and the route reads 14 days", async () => {
    await configure();
    await certify();
    await service().look();
    clock.advance(minutes(1));
    await app.get(SettingsService).setAlertChannel(ACTOR, { format: "slack", url: ALERT_URL });
    clock.advance(minutes(1));
    storage.fails = true;
    await service().look();
    clock.advance(minutes(5));
    storage.fails = false;
    await service().look();
    await service().backUp();

    expect(journal().map((attempt) => [attempt.reason, attempt.outcome, attempt.failure])).toEqual([
      ["first", "stored", null],
      ["change", "failed", "other"],
      ["retry", "stored", null],
      ["demand", "stored", null],
    ]);
    const sizes = journal().map((attempt) => attempt.size);
    expect(sizes[0]).toBeGreaterThan(0);
    expect(sizes[1]).toBeNull();
    expect((await status()).size).toBe(sizes[3]);

    const read = await admin.browser.get("/api/tool-backup/journal");
    expect(read.status).toBe(200);
    expect(((await read.json()) as { attempts: unknown[] }).attempts).toEqual(journal());
    clock.advance(15 * 24 * 3_600_000);
    expect(service().journal(new Date(clock.now().getTime() - 14 * 24 * 3_600_000))).toEqual([]);
    expect(journal()).toHaveLength(4);
    expect((await get("/api/tool-backup/journal")).status).toBe(401);
  });

  it("forgets the backups Pitrus deletes, and the failures no older backup kept precedes", async () => {
    await configure("pitrus_deletes");
    await certify();
    storage.fails = true;
    await service().backUp();
    storage.fails = false;
    for (let hour = 0; hour < 34 * 24; hour += 8) {
      await service().backUp();
      clock.advance(8 * 3_600_000);
    }
    const kept = (await stored()).backups.length;
    expect(journal().filter((attempt) => attempt.outcome === "stored")).toHaveLength(kept);
    expect(journal().filter((attempt) => attempt.outcome === "failed")).toEqual([]);
  }, 60_000);

  it("forgets, once a day, a backup the bucket's rules expired, and keeps everything while nothing is deleted", async () => {
    for (const retention of ["lifecycle_rules", "keep_everything"] as const) {
      await configure(retention);
      if (retention === "lifecycle_rules") await certify();
      const before = journal().length;
      await service().backUp();
      const [oldest] = (await stored()).backups;
      if (oldest === undefined) throw new Error("No backup.");
      const keys = toolBackupKeys(oldest.manifest.interface, oldest.manifest.backup);
      for (const key of storage.current.keys().filter((found) => found.startsWith(keys.key.replace(/[^/]*$/, "")))) {
        await storage.current.delete(key);
      }
      clock.advance(24 * 3_600_000);
      await service().backUp();
      const stillThere = journal().length;
      expect(stillThere).toBe(retention === "lifecycle_rules" ? before + 1 : before + 2);
    }
  });
});

describe("the key of a backup", () => {
  it("opens with the master key only", async () => {
    await configure();
    await certify();
    await service().backUp();
    const manifest = (await stored()).backups[0]?.manifest;
    if (manifest === undefined) throw new Error("No backup.");
    const sealed = storage.current.bytes(toolBackupKeys(manifest.interface, manifest.backup).key) ?? new Uint8Array();
    const other = await ageStreamEncryption.generateKeyPair();
    await expect(unsealToolBackupKey(ageStreamEncryption, sealed, other.privateKey)).rejects.toThrow();
    storage.current.alter(toolBackupKeys(manifest.interface, manifest.backup).data, (bytes) => bytes.subarray(1));
    const key = await unsealToolBackupKey(ageStreamEncryption, sealed, master.privateKey);
    await expect(openToolBackup(storage.current, ageStreamEncryption, manifest, key)).rejects.toBeInstanceOf(
      RepositoryError,
    );
  });
});
