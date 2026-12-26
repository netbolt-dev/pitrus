import { createReadStream, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";

import {
  ageStreamEncryption,
  certifyInterface,
  deriveCertificationKey,
  interfaceId,
  interfaceRetirementKey,
  type KeyPair,
  type OutboundRule,
  listToolBackups,
  parseVerifyingKey,
  readInterfaceRetirement,
  retireInterface,
  SigningKey,
  unsealToolBackupKey,
  writeToolBackup,
} from "@pitrus/core";
import { MemoryObjectStorage } from "@pitrus/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { code, createAccountKey, createMasterKey, firstAdmin, type Admin } from "../keys/keys.test-support.js";
import type { MonitoringPorts } from "../monitoring/monitoring.ports.js";
import {
  app,
  auditRows,
  Browser,
  clock,
  newPasskey,
  post,
  seedAccount,
  SETUP_TOKEN,
  setUp,
  startServerWith,
  stopServer,
} from "../server.test-support.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { SettingsService } from "../settings/settings.service.js";
import type { RestoreCandidates } from "./restore.service.js";
import { ToolBackupService } from "./tool-backup.service.js";
import { knownMigrations, latestMigration, privateFolder, snapshot } from "./tool-data-file.js";

/** The name of the latest migration this version knows. */
function latestMigrationName(): string {
  const latest = knownMigrations().at(-1);
  if (latest === undefined) throw new Error("No migration.");
  return latest;
}

// The restore of the tool data on a new installation, from a tool backup in a storage in memory (docs/adr/0032): a
// first server makes the backup, then a second one, on an empty tool data, gets everything back with the master key.

/** The storage of the tests; `onGet` runs before each read, as something that happens while the restore reads. */
const storage = {
  current: new MemoryObjectStorage(),
  onGet: undefined as ((key: string) => void) | undefined,
  /** The rules of outbound addresses the restore gave the storage. */
  rules: [] as OutboundRule[],
};
const ports: MonitoringPorts = {
  inspect: (_access, _rule, now) => Promise.resolve({ checkedAt: now }),
  storage: (_, rule) => {
    storage.rules.push(rule);
    return {
      put: (key, content) => storage.current.put(key, content),
      get: (key) => {
        storage.onGet?.(key);
        return storage.current.get(key);
      },
      stat: (key) => storage.current.stat(key),
      list: (prefix) => storage.current.list(prefix),
      delete: (key) => storage.current.delete(key),
    };
  },
  send: () => Promise.resolve(),
  engine: () => undefined,
};

const STORAGE = {
  endpoint: "https://storage.invalid",
  region: "test",
  bucket: "bucket",
  prefix: "pitrus",
  pathStyle: true,
  accessKeyId: "access",
  secretAccessKey: "secret-key-of-the-storage",
};
const ACTOR = { account: { id: "account-test", name: "Test" }, ipAddress: "127.0.0.1" };

let admin: Admin;
let master: KeyPair;

function database(): Database {
  return app.get<Database>(DATABASE);
}

/** The first installation: an administrator, the master key, the storage, a certified interface key, a backup. */
async function firstInstallation(change?: (database: Database) => void, more?: () => Promise<void>): Promise<void> {
  await startServerWith(ports);
  admin = await firstAdmin();
  master = await createMasterKey(admin, await createAccountKey(admin));
  await app.get(SettingsService).setStorage(ACTOR, { ...STORAGE, retention: "lifecycle_rules" });
  const backups = app.get(ToolBackupService);
  const shown = backups.status();
  const certificate = certifyInterface(
    { interface: interfaceId(shown.interface), signingKey: parseVerifyingKey(shown.verifyingKey), issued: clock.now() },
    deriveCertificationKey(master.privateKey),
  );
  backups.certify(ACTOR, new TextDecoder().decode(certificate));
  change?.(database());
  expect(await backups.backUp()).toMatchObject({ status: "stored" });
  await more?.();
  await stopServer();
}

/**
 * Stores a backup signed by the interface key of the running installation, of a copy of its tool data that `change`
 * alters: what an installation that knows the interface key could store.
 */
async function storeAltered(change: (copy: DatabaseSync) => void): Promise<void> {
  const client = database().$client;
  const row = client.prepare("SELECT interface_id, signing_key, certificate FROM tool_backup").get() as {
    interface_id: string;
    signing_key: string;
    certificate: string;
  };
  const path = snapshot(client, privateFolder(":memory:"), "altered");
  try {
    const copy = new DatabaseSync(path);
    change(copy);
    const schema = latestMigration(copy);
    copy.close();
    clock.advance(60_000);
    await writeToolBackup({
      storage: storage.current,
      encryption: ageStreamEncryption,
      interface: interfaceId(row.interface_id),
      signingKey: SigningKey.parse(row.signing_key),
      certificate: new TextEncoder().encode(row.certificate),
      certificationKey: certificationKey(),
      masterKey: master.publicKey,
      created: clock.now(),
      schema,
      content: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>,
    });
  } finally {
    rmSync(path, { force: true });
  }
}

// Real work in each test: one server or two started on a tool data of their own, migrated, keys made, a backup encrypted
// and signed, then read, opened and restored. A few hundred milliseconds alone; more than the 5 s of Vitest under a
// load of 97. The waits are on what the server answers, never on a time.
const HEAVY = { timeout: 30_000 };

beforeEach(() => {
  storage.current = new MemoryObjectStorage();
  storage.onGet = undefined;
  storage.rules = [];
});
afterEach(stopServer);

const certificationKey = () => deriveCertificationKey(master.privateKey).verifyingKey;

async function candidates(body: Record<string, unknown> = {}): Promise<Response> {
  return post("/api/setup/restore/backups", {
    setupToken: SETUP_TOKEN,
    storage: STORAGE,
    certificationKey: certificationKey(),
    ...body,
  });
}

/**
 * What the browser does: lists the backups, opens the key of the one chosen (the newest by default) with the master
 * key, certifies the new key, and retires the interface of the backup at its time.
 */
async function restore(
  options: {
    key?: KeyPair;
    body?: Record<string, unknown>;
    choose?: (listed: RestoreCandidates) => RestoreCandidates["backups"][number] | undefined;
    /** The verifying key the certificate certifies for the new interface: the one prepared by default. */
    certified?: string;
  } = {},
): Promise<{ response: Response; listed: RestoreCandidates }> {
  const key = options.key ?? master;
  const listed = (await (await candidates()).json()) as RestoreCandidates;
  const chosen = options.choose === undefined ? listed.backups[0] : options.choose(listed);
  if (chosen === undefined) throw new Error("No backup listed.");
  const backupKey = await unsealToolBackupKey(
    ageStreamEncryption,
    Buffer.from(chosen.sealedKey, "base64"),
    master.privateKey,
  );
  const certificate = certifyInterface(
    {
      interface: interfaceId(listed.newInterface.interface),
      signingKey: parseVerifyingKey(options.certified ?? listed.newInterface.verifyingKey),
      issued: clock.now(),
    },
    deriveCertificationKey(key.privateKey),
  );
  const response = await post("/api/setup/restore", {
    setupToken: SETUP_TOKEN,
    storage: STORAGE,
    certificationKey: certificationKey(),
    interface: chosen.interface,
    backup: chosen.backup,
    backupKey: backupKey.reveal(),
    certificate: new TextDecoder().decode(certificate),
    retirement: new TextDecoder().decode(
      retireInterface(
        { interface: interfaceId(chosen.interface), retired: new Date(chosen.created), issued: clock.now() },
        deriveCertificationKey(key.privateKey),
      ),
    ),
    ...options.body,
  });
  return { response, listed };
}

describe("a new installation", HEAVY, () => {
  it("gets back its accounts, keys and settings, signs in with the same passkey, and backs up under a new key", async () => {
    await firstInstallation();
    const before = await startEmpty();
    const { response, listed } = await restore();
    expect(response.status).toBe(200);
    expect(listed.backups).toHaveLength(1);
    expect(listed.backups[0]?.readable).toBe(true);

    expect(database().$client.prepare("SELECT name FROM accounts").all()).toEqual([{ name: "Ada" }]);
    expect(app.get(SettingsService).storageAccess()?.bucket).toBe("bucket");
    expect(database().$client.prepare("SELECT count(*) AS count FROM sessions").get()).toEqual({ count: 0 });
    expect(auditRows().map((row) => row.action)).toContain("tool_restored");

    const status = app.get(ToolBackupService).status();
    expect(status.interface).toBe(listed.newInterface.interface);
    expect(status.interface).not.toBe(before);
    expect(status.certified).toBe(true);
    expect(status.lastBackup).toBeNull();
    // The journal told of the restored interface's backups: this installation starts its own.
    expect(status.size).toBeNull();
    expect(app.get(ToolBackupService).journal(new Date(0))).toEqual([]);
    expect(await app.get(ToolBackupService).backUp()).toMatchObject({ status: "stored" });

    // The passkey of the first installation still signs in, on the same domain.
    const browser = new Browser();
    expect((await browser.signInWithPasskey(admin.passkey)).status).toBe(200);
    expect(await browser.signedIn()).toBe(true);

    // Restored once: the setup is done, a second restore is refused.
    const again = await candidates();
    expect(await code(again)).toBe("setup_done");
  });

  it("lists nothing for another master key, and refuses a certificate it does not sign", async () => {
    await firstInstallation();
    await startEmpty();
    const other = await ageStreamEncryption.generateKeyPair();
    const foreign = await candidates({ certificationKey: deriveCertificationKey(other.privateKey).verifyingKey });
    expect(foreign.status).toBe(200);
    expect(((await foreign.json()) as RestoreCandidates).backups).toEqual([]);

    const { response } = await restore({ key: other });
    expect(response.status).toBe(400);
    expect(await code(response)).toBe("certificate_refused");
    expect(database().$client.prepare("SELECT count(*) AS count FROM accounts").get()).toEqual({ count: 0 });
  });

  it("refuses a wrong setup token, a restore not listed first, and a key that does not open the backup", async () => {
    await firstInstallation();
    await startEmpty();
    expect(await code(await candidates({ setupToken: "not-the-setup-token-0123456789abcdef" }))).toBe(
      "invalid_setup_token",
    );
    const unprepared = await post("/api/setup/restore", {
      setupToken: SETUP_TOKEN,
      storage: STORAGE,
      certificationKey: certificationKey(),
      interface: "aaaaaaaaaaaaaaaaaaaa",
      backup: "20261219-100000-000",
      backupKey: (await ageStreamEncryption.generateKeyPair()).privateKey.reveal(),
      certificate: "x",
      retirement: "x",
    });
    expect(await code(unprepared)).toBe("restore_not_prepared");

    const wrongKey = (await ageStreamEncryption.generateKeyPair()).privateKey.reveal();
    const { response } = await restore({ body: { backupKey: wrongKey } });
    expect(response.status).toBe(422);
    expect(await code(response)).toBe("tool_backup_refused");
  });

  it("refuses the backup of a later version of Pitrus, and one of another installation", async () => {
    await firstInstallation((tool) => {
      tool.$client
        .prepare("INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES ('x', 0, ?)")
        .run("29991231000000_later");
    });
    await startEmpty();
    const listed = (await (await candidates()).json()) as RestoreCandidates;
    expect(listed.backups[0]?.readable).toBe(false);
    const { response } = await restore();
    expect(await code(response)).toBe("tool_backup_newer");
    await stopServer();

    storage.current = new MemoryObjectStorage();
    const elsewhere = await ageStreamEncryption.generateKeyPair();
    await firstInstallation(undefined, () =>
      storeAltered((copy) => {
        copy
          .prepare("UPDATE master_key SET certification_key = ?")
          .run(deriveCertificationKey(elsewhere.privateKey).verifyingKey);
      }),
    );
    await startEmpty();
    const foreign = await restore();
    expect(await code(foreign.response)).toBe("tool_backup_foreign");
    expect(database().$client.prepare("SELECT count(*) AS count FROM accounts").get()).toEqual({ count: 0 });
  });

  it("refuses, before changing anything, a backup that lacks a table or a column of its version", async () => {
    await firstInstallation(undefined, () =>
      storeAltered((copy) => {
        copy.exec("DROP TABLE monitoring");
      }),
    );
    await startEmpty();
    const missingTable = await restore();
    expect(missingTable.response.status).toBe(422);
    expect(await code(missingTable.response)).toBe("tool_backup_refused");
    await stopServer();

    storage.current = new MemoryObjectStorage();
    await firstInstallation(undefined, () =>
      storeAltered((copy) => {
        copy.exec("ALTER TABLE invitations DROP COLUMN expires_at");
      }),
    );
    await startEmpty();
    const missingColumn = await restore();
    expect(await code(missingColumn.response)).toBe("tool_backup_refused");
    expect(database().$client.prepare("SELECT count(*) AS count FROM accounts").get()).toEqual({ count: 0 });
    expect(auditRows().map((row) => row.action)).not.toContain("tool_restored");
  });

  it("keeps the audit log of the new installation, its refused setups among it, after the backup's", async () => {
    await firstInstallation();
    await startEmpty();
    expect(await code(await candidates({ setupToken: "not-the-setup-token-0123456789abcdef" }))).toBe(
      "invalid_setup_token",
    );
    const before = auditRows().map((row) => row.action);
    expect(before).toContain("setup_refused");
    expect((await restore()).response.status).toBe(200);
    const after = auditRows();
    const actions = after.map((row) => row.action);
    // The backup's log first, then what this installation recorded, then the restore.
    expect(actions.slice(-before.length - 1)).toEqual([...before, "tool_restored"]);
    expect(actions.indexOf("tool_backup_certified")).toBeLessThan(actions.lastIndexOf("setup_refused"));
    expect(new Set(after.map((row) => row.id)).size).toBe(after.length);
  });

  it("is refused once an account exists", async () => {
    await firstInstallation();
    await startEmpty();
    await setUp(new Browser(), newPasskey());
    expect(await code(await candidates())).toBe("setup_done");
  });
});

describe("the backup restored", HEAVY, () => {
  it("is the one chosen, not another of the same interface", async () => {
    // Two backups of the first installation, with two alert addresses.
    await firstInstallation(undefined, async () => {
      clock.advance(60_000);
      await app
        .get(SettingsService)
        .setAlertChannel(ACTOR, { format: "json", url: "https://alerts.invalid/hook/second" });
      expect(await app.get(ToolBackupService).backUp()).toMatchObject({ status: "stored" });
    });
    await startEmpty();
    const { response, listed } = await restore({ choose: (found) => found.backups[1] });
    expect(response.status).toBe(200);
    expect(listed.backups).toHaveLength(2);
    expect(await response.json()).toEqual({ backup: listed.backups[1]?.backup, created: listed.backups[1]?.created });
    expect(app.get(SettingsService).alertAddress()).toBeUndefined();
    const restored = auditRows().find((row) => row.action === "tool_restored");
    expect(restored?.details).toMatchObject({ backup: listed.backups[1]?.backup });
  });

  it("of an older version of Pitrus is brought to this version's schema", async () => {
    // A backup made before the latest migration, which lets an account sign in with a password: without its tables and
    // columns, and without its record. The next migration changes what is undone here.
    const latest = latestMigrationName();
    expect(latest).toMatch(/_passwords$/u);
    await firstInstallation(undefined, () =>
      storeAltered((copy) => {
        // The latest migration undone.
        copy.exec("DROP TABLE totp_secrets; DROP TABLE passwords");
        copy.exec("ALTER TABLE ceremonies DROP COLUMN totp_secret; ALTER TABLE installation DROP COLUMN name_secret");
        copy.prepare("DELETE FROM __drizzle_migrations WHERE name = ?").run(latest);
      }),
    );
    await startEmpty();
    const listed = (await (await candidates()).json()) as RestoreCandidates;
    expect(listed.backups[0]?.schema).not.toBe(latest);
    expect(listed.backups[0]?.readable).toBe(true);
    const { response } = await restore();
    expect(response.status).toBe(200);
    expect(database().$client.prepare("SELECT name FROM accounts").all()).toEqual([{ name: "Ada" }]);
    expect(latestMigration(database().$client)).toBe(latest);
    expect(app.get(ToolBackupService).status()).toMatchObject({ certified: true, missing: [] });
  });

  it("drops the ceremonies under way, and closes every session", async () => {
    await firstInstallation((tool) => {
      tool.$client
        .prepare("INSERT INTO ceremonies (token_hash, kind, challenge, expires_at) VALUES (?, 'sign_in', 'c', ?)")
        .run("ceremony-of-the-lost-server", new Date(clock.now().getTime() + 3_600_000).toISOString());
    });
    await startEmpty();
    expect((await restore()).response.status).toBe(200);
    expect(database().$client.prepare("SELECT count(*) AS count FROM ceremonies").get()).toEqual({ count: 0 });
    expect(database().$client.prepare("SELECT count(*) AS count FROM sessions").get()).toEqual({ count: 0 });
  });
});

describe("the storage of the restore", HEAVY, () => {
  it("is reached under the server's rule of outbound addresses, and its address checked as a saved one", async () => {
    await firstInstallation();
    await startEmpty();
    storage.rules = [];
    expect((await restore()).response.status).toBe(200);
    const rule = app.get(OutboundAddresses).rule;
    expect(rule.allowLoopback).toBe(false);
    expect(storage.rules.length).toBeGreaterThan(0);
    for (const given of storage.rules) expect(given).toEqual(rule);
  });

  it("refuses an address of this machine, before reaching it", async () => {
    await firstInstallation();
    await startEmpty();
    storage.rules = [];
    const loopback = await candidates({ storage: { ...STORAGE, endpoint: "https://127.0.0.1:9000" } });
    expect(await code(loopback)).toBe("outbound_address_refused");
    expect(storage.rules).toEqual([]);
  });
});

describe("the procedures of the backup", HEAVY, () => {
  it("left running, cleaning up or waiting for the person are interrupted", async () => {
    await firstInstallation((tool) => {
      const at = clock.now().toISOString();
      const agent = tool.$client.prepare(
        `INSERT INTO agents (id, resource_name, server_ref, server_name, verifying_key, image, state, created_at, updated_at)
         VALUES (?, ?, ?, 'Server', 'key', 'image', 'installed', ?, ?)`,
      );
      for (const id of ["agent-1", "agent-2", "agent-3"]) agent.run(id, `pitrus-${id}`, `server-${id}`, at, at);
      const insert = tool.$client.prepare(
        `INSERT INTO procedures (id, kind, agent_id, input, state, detail, answers, created_at, updated_at)
         VALUES (?, 'install-agent', ?, '{}', ?, ?, '{}', ?, ?)`,
      );
      // One unfinished procedure per agent, as the registry wants; a finished one next to the first.
      insert.run("running-one", "agent-1", "running", null, at, at);
      insert.run("finished-one", "agent-1", "finished", null, at, at);
      insert.run("cleaning-up-one", "agent-2", "cleaning-up", null, at, at);
      insert.run("awaiting-one", "agent-3", "awaiting-person", JSON.stringify({ phase: "clean-up" }), at, at);
    });
    await startEmpty();
    expect((await restore()).response.status).toBe(200);
    const rows = database().$client.prepare("SELECT id, state, detail FROM procedures ORDER BY id").all();
    const interrupted = (phase: string) => JSON.stringify({ phase, error: "ServerStopped" });
    expect(rows).toEqual([
      { id: "awaiting-one", state: "interrupted", detail: interrupted("clean-up") },
      { id: "cleaning-up-one", state: "interrupted", detail: interrupted("clean-up") },
      { id: "finished-one", state: "finished", detail: null },
      { id: "running-one", state: "interrupted", detail: interrupted("run") },
    ]);
  });
});

describe("a restore that is not what was prepared", HEAVY, () => {
  it("is refused without the setup token, even once prepared", async () => {
    await firstInstallation();
    await startEmpty();
    const { response } = await restore({ body: { setupToken: "not-the-setup-token-0123456789abcdef" } });
    expect(await code(response)).toBe("invalid_setup_token");
    expect(database().$client.prepare("SELECT count(*) AS count FROM accounts").get()).toEqual({ count: 0 });
  });

  it("is refused when the certificate certifies another key than the one prepared", async () => {
    await firstInstallation();
    await startEmpty();
    // Certified by the master key, for the interface prepared, but for another signing key.
    const { response } = await restore({ certified: SigningKey.generate().verifyingKey });
    expect(await code(response)).toBe("certificate_refused");
    expect(database().$client.prepare("SELECT count(*) AS count FROM accounts").get()).toEqual({ count: 0 });
  });

  it("changes nothing when an account was created while it read the backup", async () => {
    await firstInstallation();
    await startEmpty();
    // The first account is created as the restore downloads the data: after its first check, before it replaces.
    storage.onGet = (key) => {
      if (key.endsWith("/data") && storage.onGet !== undefined) {
        storage.onGet = undefined;
        seedAccount("grace");
      }
    };
    const { response } = await restore();
    expect(await code(response)).toBe("setup_done");
    expect(database().$client.prepare("SELECT name FROM accounts").all()).toEqual([{ name: "grace" }]);
    expect(auditRows().map((row) => row.action)).not.toContain("tool_restored");
  });
});

describe("the interface of the lost server", HEAVY, () => {
  it("is retired at the time of the backup restored: none of its later backups is trusted again", async () => {
    // Two backups of the first installation: the restore takes the older, as if the newer came from a thief.
    await firstInstallation(undefined, async () => {
      clock.advance(60_000);
      expect(await app.get(ToolBackupService).backUp()).toMatchObject({ status: "stored" });
    });
    await startEmpty();
    const { response, listed } = await restore({ choose: (found) => found.backups[1] });
    expect(response.status).toBe(200);
    const [newer, older] = listed.backups;
    if (newer === undefined || older === undefined) throw new Error("Two backups expected.");
    expect(newer.interface).toBe(older.interface);

    const retired = storage.current.bytes(interfaceRetirementKey(interfaceId(older.interface)));
    expect(retired).toBeDefined();
    expect(
      readInterfaceRetirement(retired ?? new Uint8Array(), certificationKey(), interfaceId(older.interface)).retired,
    ).toEqual(new Date(older.created));
    const after = await listToolBackups(storage.current, certificationKey());
    expect(after.backups.map((found) => found.manifest.backup)).toEqual([older.backup]);
    expect(after.issues).toEqual([
      { key: `interface/${newer.interface}/${newer.backup}/manifest`, kind: "invalid-signature" },
    ]);
  });

  it("is refused when the retirement is not signed by the master key, or names another time", async () => {
    await firstInstallation();
    await startEmpty();
    const listed = (await (await candidates()).json()) as RestoreCandidates;
    const chosen = listed.backups[0];
    if (chosen === undefined) throw new Error("No backup listed.");
    const retirement = (key: SigningKey, retired: Date) =>
      new TextDecoder().decode(
        retireInterface({ interface: interfaceId(chosen.interface), retired, issued: clock.now() }, key),
      );
    const forged = await restore({ body: { retirement: retirement(SigningKey.generate(), new Date(chosen.created)) } });
    expect(await code(forged.response)).toBe("certificate_refused");
    const later = new Date(new Date(chosen.created).getTime() + 60_000);
    const elsewhen = await restore({
      body: { retirement: retirement(deriveCertificationKey(master.privateKey), later) },
    });
    expect(await code(elsewhen.response)).toBe("certificate_refused");
    expect(database().$client.prepare("SELECT count(*) AS count FROM accounts").get()).toEqual({ count: 0 });
    expect(storage.current.keys().some((key) => key.endsWith("/retired"))).toBe(false);
  });
});

/** Starts the second installation, on an empty tool data; the identifier of its interface key before the restore. */
async function startEmpty(): Promise<string> {
  await startServerWith(ports);
  return app.get(ToolBackupService).status().interface;
}
