// The return on its feet of Pitrus, end to end, against Garage in Docker (docs/adr/0032): a first installation, with
// its tool data in a folder, backs it up to the bucket; the folder is deleted; a new installation, in an empty folder,
// with only the master key and the bucket, gets back its accounts, sealed keys, settings and history, and its
// administrator signs in with the same passkey and opens the same keys, and the monitoring finds again the restore
// window of a chain an agent wrote in the bucket. Everything goes through the real S3 adapter; only the engine that
// reads the chain is the core's fake.

import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ageStreamEncryption,
  certifyInterface,
  deriveCertificationKey,
  interfaceId,
  type KeyPair,
  listToolBackups,
  parseVerifyingKey,
  retireInterface,
  Secret,
  TOOL_BACKUPS_PREFIX,
  unsealToolBackupKey,
} from "@pitrus/core";
import { S3ObjectStorage } from "@pitrus/storage-s3";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import type { UnlockMaterial } from "../src/keys/keys.service.js";
import {
  CHAIN_AGENT,
  CHAIN_DATABASE,
  chainEngine,
  writeAgentWithAChain,
} from "../src/monitoring/chain.test-support.js";
import { defaultMonitoringPorts, type MonitoringPorts } from "../src/monitoring/monitoring.ports.js";
import {
  createAccountKey,
  createMasterKey,
  firstAdmin,
  openSealed,
  unlock,
  type Admin,
} from "../src/keys/keys.test-support.js";
import type { RestoreCandidates } from "../src/tool-backup/restore.service.js";
import type { ToolBackupStatus } from "../src/tool-backup/tool-backup.service.js";
import { SettingsService } from "../src/settings/settings.service.js";
import {
  app,
  auditRows,
  Browser,
  clock,
  post,
  SETUP_TOKEN,
  startServerWith,
  stopServer,
} from "../src/server.test-support.js";
import { type Garage, startGarage } from "./garage.js";
import { RUN_LABEL, TEST_LABEL } from "./global-setup.js";

let garage: Garage | undefined;
const folders: string[] = [];

beforeAll(async () => {
  garage = await startGarage({ [TEST_LABEL]: "server", [RUN_LABEL]: inject("pitrusTestRun") });
});

afterAll(async () => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  await garage?.container.stop({ remove: true, removeVolumes: true });
});

function bucket(): Garage {
  if (garage === undefined) throw new Error("Garage did not start.");
  return garage;
}

/** A new, empty folder for the tool data of one installation. */
function emptyFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "pitrus-install-"));
  folders.push(folder);
  return folder;
}

const PREFIX = `installation-${randomBytes(4).toString("hex")}`;

function storage() {
  return {
    endpoint: bucket().endpoint,
    region: bucket().region,
    bucket: bucket().bucket,
    prefix: PREFIX,
    pathStyle: true,
    accessKeyId: bucket().accessKey,
    secretAccessKey: bucket().secretKey,
  };
}

function repository(): S3ObjectStorage {
  return new S3ObjectStorage({
    endpoint: bucket().endpoint,
    region: bucket().region,
    bucket: bucket().bucket,
    accessKey: Secret.of(bucket().accessKey),
    secretKey: Secret.of(bucket().secretKey),
    prefix: `${PREFIX}/`,
    pathStyle: true,
  });
}

const ACTOR = { account: { id: "account-test", name: "Test" }, ipAddress: "127.0.0.1" };

/** The ports of a deployed server, but for the engine of the chain written by the test, and alerts sent nowhere. */
const ports: MonitoringPorts = {
  ...defaultMonitoringPorts(),
  send: () => Promise.resolve(),
  engine: (name) => (name === chainEngine.name ? chainEngine : undefined),
};

/** Garage answers on this machine: the server allows loopback addresses, as in development only (docs/adr/0028). */
const IN_DEVELOPMENT = { allowLoopbackAddresses: true } as const;

describe("a new installation in an empty folder", () => {
  it("gets everything back from the bucket with the master key, and backs up again under a new key", async () => {
    // The first installation: an administrator, their account key, the master key, the storage, a backup.
    const first = emptyFolder();
    await startServerWith(ports, { ...IN_DEVELOPMENT, databasePath: join(first, "data", "pitrus.sqlite") });
    const admin: Admin = await firstAdmin();
    const accountKey: KeyPair = await createAccountKey(admin);
    const master = await createMasterKey(admin, accountKey);
    await app.get(SettingsService).setStorage(ACTOR, { ...storage(), retention: "lifecycle_rules" });
    await app.get(SettingsService).setAlertChannel(ACTOR, { format: "json", url: "https://alerts.invalid/hook/token" });
    const shown = (await (await admin.browser.get("/api/tool-backup")).json()) as ToolBackupStatus;
    expect(shown.missing).toEqual(["certificate"]);
    const certified = await admin.browser.post("/api/tool-backup/certificate", {
      certificate: new TextDecoder().decode(
        certifyInterface(
          {
            interface: interfaceId(shown.interface),
            signingKey: parseVerifyingKey(shown.verifyingKey),
            issued: clock.now(),
          },
          deriveCertificationKey(master.privateKey),
        ),
      ),
    });
    expect(certified.status).toBe(204);
    const ran = (await (await admin.browser.post("/api/tool-backup/run")).json()) as { outcome: string };
    expect(ran.outcome).toBe("stored");
    const history = auditRows().map((row) => row.action);
    // An agent writes its chain in the bucket, which the lost server's monitoring read: its window ends a minute ago.
    const firstNow = clock.now();
    await writeAgentWithAChain({
      storage: repository(),
      certificationKey: deriveCertificationKey(master.privateKey),
      chainKey: (await ageStreamEncryption.generateKeyPair()).publicKey,
      now: firstNow,
    });
    await stopServer();
    rmSync(first, { recursive: true, force: true });

    // The new installation, in an empty folder: the browser lists the backups with the certification key it derives
    // from the master key, opens the key of the newest, and certifies the new interface key.
    const second = emptyFolder();
    const databasePath = join(second, "data", "pitrus.sqlite");
    await startServerWith(ports, { ...IN_DEVELOPMENT, databasePath });
    const certificationKey = deriveCertificationKey(master.privateKey).verifyingKey;
    const listing = await post("/api/setup/restore/backups", {
      setupToken: SETUP_TOKEN,
      storage: storage(),
      certificationKey,
    });
    expect(listing.status).toBe(200);
    const candidates = (await listing.json()) as RestoreCandidates;
    expect(candidates.backups).toHaveLength(1);
    expect(candidates.refused).toBe(0);
    const chosen = candidates.backups[0];
    if (chosen === undefined) throw new Error("No backup listed.");
    const backupKey = await unsealToolBackupKey(
      ageStreamEncryption,
      Buffer.from(chosen.sealedKey, "base64"),
      master.privateKey,
    );
    const restored = await post("/api/setup/restore", {
      setupToken: SETUP_TOKEN,
      storage: storage(),
      certificationKey,
      interface: chosen.interface,
      backup: chosen.backup,
      backupKey: backupKey.reveal(),
      certificate: new TextDecoder().decode(
        certifyInterface(
          {
            interface: interfaceId(candidates.newInterface.interface),
            signingKey: parseVerifyingKey(candidates.newInterface.verifyingKey),
            issued: clock.now(),
          },
          deriveCertificationKey(master.privateKey),
        ),
      ),
      retirement: new TextDecoder().decode(
        retireInterface(
          { interface: interfaceId(chosen.interface), retired: new Date(chosen.created), issued: clock.now() },
          deriveCertificationKey(master.privateKey),
        ),
      ),
    });
    expect(restored.status).toBe(200);
    // The decrypted copy does not stay in the private folder.
    expect(readdirSync(join(second, "data", "tool-backup"))).toEqual([]);

    // It holds after a restart, from the file.
    await stopServer();
    await startServerWith(ports, { ...IN_DEVELOPMENT, databasePath });
    expect(existsSync(databasePath)).toBe(true);

    // The history, the settings, and the administrator with the same passkey and the same sealed keys.
    const actions = auditRows().map((row) => row.action);
    expect(actions.slice(0, history.length)).toEqual(history);
    expect(actions).toContain("tool_restored");
    expect(app.get(SettingsService).storageAccess()?.bucket).toBe(bucket().bucket);
    expect(app.get(SettingsService).alertAddress()?.url.reveal()).toBe("https://alerts.invalid/hook/token");
    const browser = new Browser();
    expect((await browser.signInWithPasskey(admin.passkey)).status).toBe(200);
    const unlocked = await unlock({ ...admin, browser });
    expect(unlocked.status).toBe(200);
    const material = (await unlocked.json()) as UnlockMaterial;
    expect(material.masterKey).not.toBeNull();
    expect(await openSealed(material.masterKey ?? "", accountKey.privateKey)).toBe(master.privateKey.reveal());

    // The monitoring of the new installation finds the chain again, with the certification key restored.
    const checked = (await (await browser.post("/api/monitoring/check", {})).json()) as {
      status: string;
      agents: { agent: string; databases: { database: string; window: { start: string; end: string }[] }[] }[];
    };
    expect(checked.status).toBe("checked");
    expect(checked.agents.map((agent) => agent.agent)).toEqual([CHAIN_AGENT]);
    expect(checked.agents[0]?.databases[0]).toMatchObject({
      database: CHAIN_DATABASE,
      window: [
        {
          start: new Date(firstNow.getTime() - 58 * 60_000).toISOString(),
          end: new Date(firstNow.getTime() - 60_000 - 1).toISOString(),
        },
      ],
    });

    // The backups go on under the new interface key, next to the first installation's.
    const status = (await (await browser.get("/api/tool-backup")).json()) as ToolBackupStatus;
    expect(status).toMatchObject({ missing: [], certified: true, interface: candidates.newInterface.interface });
    const again = (await (await browser.post("/api/tool-backup/run")).json()) as { outcome: string };
    expect(again.outcome).toBe("stored");
    const found = await listToolBackups(repository(), certificationKey);
    expect(found.issues).toEqual([]);
    expect(new Set(found.backups.map((backup) => backup.manifest.interface))).toEqual(
      new Set([chosen.interface, candidates.newInterface.interface]),
    );
    const keys: string[] = [];
    for await (const key of repository().list(TOOL_BACKUPS_PREFIX)) keys.push(key);
    // Two certificates, the retirement of the first installation's interface, and three objects a backup.
    expect(keys).toHaveLength(2 + 1 + 2 * 3);
    expect(keys).toContain(`interface/${chosen.interface}/retired`);
    await stopServer();
  });
});
