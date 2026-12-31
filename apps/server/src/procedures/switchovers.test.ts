import {
  ageStreamEncryption,
  agentId,
  agentKey,
  backupKey,
  basisKey,
  certifyAgent,
  chainId,
  ChainIndexWriter,
  type CopyBackCheck,
  databaseId,
  type DatabaseAccess,
  type DatabaseState,
  deriveCertificationKey,
  digestOf,
  type IndexEntry,
  type JobTask,
  lineage,
  logPosition,
  restoredName,
  procedureId,
  Secret,
  sealChainKey,
  sealedKeyKey,
  segmentKey,
  serverRef,
  type ServerRef,
  SigningKey,
  stateKey,
  timeRange,
  writeAgentState,
} from "@pitrus/core";
import {
  FAKE_COPY_BACK_CHECK,
  FAKE_COPY_BACK_FINDINGS,
  FakeEngine,
  FakePlatform,
  MemoryObjectStorage,
} from "@pitrus/core/testing";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE as TOOL_DATA } from "../database/database.module.js";
import { agents, procedures, protectedDatabases, restoredDatabases } from "../database/schema.js";
import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  type Admin,
} from "../keys/keys.test-support.js";
import { app, auditRows, clock, startServerWithPorts, stopServer } from "../server.test-support.js";
import { ProceduresService, type ProcedureView, type RestoredView } from "./procedures.service.js";

// The two switchovers of a restored copy (docs/adr/0036, 0037), through the API, on the fake platform and engine of
// the core: the check of a copy back, the copy back, the repoint and the discard of the working database it leaves,
// with the registry at each step. The copy is registered as a finished restore leaves it, next to an original whose
// chain the repository holds, as the agent writes it.

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const STORAGE_SECRET = "storage-secret-of-the-test-0123456789";
const MAIN_PASSWORD = "main-password-of-the-test-0123456789";
const AGENT = agentId("agent-test1");
const ORIGINAL = databaseId("db-orders");
const RESTORE = procedureId("rrestoreoftest01");
const COPY = restoredName(RESTORE);
const LINEAGE = lineage("1");
const SECRETS = [PLATFORM_KEY, STORAGE_SECRET, MAIN_PASSWORD];

/** The engine of the tests, whose check of a copy back prints what it found, as the real one does. */
class CheckingEngine extends FakeEngine {
  findings: CopyBackCheck = FAKE_COPY_BACK_FINDINGS;

  override copyBackCheck(restored: DatabaseAccess, original: DatabaseAccess, workPath: string): JobTask {
    const task = super.copyBackCheck(restored, original, workPath);
    return {
      ...task,
      script: [task.script, `echo '${FAKE_COPY_BACK_CHECK} ${JSON.stringify(this.findings)}'`].join("\n"),
    };
  }
}

let engine: CheckingEngine;
let platform: FakePlatform;
let storage: MemoryObjectStorage;
let ada: Admin;
let signingKey: SigningKey;

beforeEach(async () => {
  engine = new CheckingEngine();
  storage = new MemoryObjectStorage();
  platform = new FakePlatform({ engine, apiKey: Secret.of(PLATFORM_KEY) });
  await startServerWithPorts({ platform: () => platform, engine, storage: () => storage });
  ada = await firstAdmin();
});

afterEach(stopServer);

function tool(): Database {
  return app.get<Database>(TOOL_DATA);
}

async function settled(): Promise<void> {
  await app.get(ProceduresService).settled();
}

async function view(id: string): Promise<ProcedureView> {
  return (await (await ada.browser.get(`/api/procedures/${id}`)).json()) as ProcedureView;
}

async function run(id: string, automatic = false): Promise<ProcedureView> {
  const response = await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false, automatic });
  expect(response.status, await response.clone().text()).toBe(202);
  await settled();
  return view(id);
}

/** Reports the step the procedure waits for the person to carry out, then runs it on. */
async function report(id: string, step: string, given: Record<string, unknown> = {}): Promise<ProcedureView> {
  const shown = await view(id);
  expect(shown.state, JSON.stringify(shown.detail)).toBe("awaiting-person");
  expect(shown.pending?.step).toBe(step);
  const reported = await ada.browser.post(`/api/procedures/${id}/answers`, { step, report: given });
  expect(reported.status, await reported.clone().text()).toBe(204);
  return run(id);
}

async function confirm(id: string, typed: string): Promise<Response> {
  const response = await ada.browser.post(
    `/api/procedures/${id}/confirmation`,
    { confirmation: typed },
    await confirmed(ada),
  );
  await settled();
  return response;
}

async function restoredCopy(): Promise<RestoredView> {
  const { restored } = (await (await ada.browser.get("/api/restored")).json()) as { restored: RestoredView[] };
  const found = restored.find((copy) => copy.id === RESTORE);
  if (found === undefined) throw new Error("The restored copy is not listed.");
  return found;
}

function protectedState(id: string): string | undefined {
  return tool().select().from(protectedDatabases).where(eq(protectedDatabases.id, id)).get()?.state;
}

/** A minute before the clock of the tests, at 10:00 UTC. */
function before(minutes: number): Date {
  return new Date(clock.now().getTime() - minutes * 60_000);
}

/** Stands for the agent: writes its state, signed with its key. */
let stateSequence = 0;

async function agentWrites(databases: DatabaseState[]): Promise<void> {
  // Each state after the one before, as the agent numbers them.
  stateSequence += 1;
  const state = { agent: AGENT, sequence: stateSequence, written: clock.now(), databases };
  await storage.put(stateKey(AGENT, stateSequence), writeAgentState(state, signingKey));
}

/** The databases the agent's service was last given, as its settings list them, by identifier. */
function agentDatabases(): { id: string; abandoned: boolean; fullBackupRequest?: string }[] {
  const [agent] = [...platform.agents.values()];
  const listed = agent?.settings.find((variable) => variable.name === "PITRUS_DATABASES")?.value;
  const databases = JSON.parse(typeof listed === "string" ? listed : "[]") as {
    id: string;
    abandoned: boolean;
    fullBackupRequest?: string;
  }[];
  return databases.sort((a, b) => (a.id === ORIGINAL ? -1 : b.id === ORIGINAL ? 1 : a.id.localeCompare(b.id)));
}

/**
 * An installation with a sealed platform key handed over, its storage and master key; an agent and a protected
 * database, whose chain the repository holds (a full backup from 9:00 to 9:02, then a segment a minute); and the copy a
 * restore of it to 9:30 left, restored, its summary read. The agent's signing key is handed over. `byHand` puts the
 * original on a server of that name, and registers the agent as installed there by hand, under the name alone.
 */
async function restoredNextToTheOriginal(byHand?: string): Promise<{ original: string; copy: string }> {
  const accountKey = await createAccountKey(ada);
  const master = await createMasterKey(ada, accountKey);
  for (const [path, body] of [
    ["/api/settings/platform-access", { mode: "sealed", panelUrl: "https://panel.example.test" }],
    [
      "/api/settings/storage",
      {
        endpoint: "https://s3.example.test",
        region: "eu-west-1",
        bucket: "pitrus-test",
        prefix: "pitrus",
        pathStyle: true,
        accessKeyId: "access-key-of-the-test",
        secretAccessKey: STORAGE_SECRET,
        retention: "lifecycle_rules",
      },
    ],
  ] as const) {
    expect((await ada.browser.put(path, body, await confirmed(ada))).status, path).toBe(204);
  }
  expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  // Both run with activation's settings: the copy as the restore started it, from the original's data.
  const original = platform.addDatabase({
    name: "orders",
    mainPassword: Secret.of(MAIN_PASSWORD),
    startup: ["--log=on"],
    ...(byHand === undefined ? {} : { server: serverRef(`s-${byHand}`), serverName: byHand }),
  });
  // On the original's server, as a restore creates it: its jobs run there.
  const copy = platform.addDatabase({
    name: COPY,
    mainPassword: Secret.of(MAIN_PASSWORD),
    startup: ["--log=on"],
    ...(byHand === undefined ? {} : { server: serverRef(`s-${byHand}`), serverName: byHand }),
  });
  // The restore created it, which a discard checks before deleting it.
  Object.assign(copy, { createdByPitrus: true });
  signingKey = SigningKey.generate();
  const at = clock.now().toISOString();
  tool()
    .insert(agents)
    .values({
      id: AGENT,
      resourceName: `pitrus-agent-${AGENT}`,
      serverRef: byHand === undefined ? original.server : platform.serverRefShown(byHand),
      serverName: byHand ?? "server",
      verifyingKey: signingKey.verifyingKey,
      image: "registry.test/pitrus/agent:1",
      state: "installed",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  tool()
    .insert(protectedDatabases)
    .values({
      id: ORIGINAL,
      agentId: AGENT,
      platformRef: original.ref,
      name: "orders",
      engine: engine.name,
      version: "1",
      host: original.host,
      port: 5432,
      replicationUser: "pitrus",
      passwordGeneration: 1,
      state: "protected",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  tool()
    .insert(procedures)
    .values({
      id: RESTORE,
      kind: "restore",
      agentId: AGENT,
      databaseId: ORIGINAL,
      input: {},
      progress: {
        procedure: "restore",
        id: RESTORE,
        status: "finished",
        confirmed: true,
        finished: [],
        known: { [`name:${COPY}`]: { ref: copy.ref, host: copy.host, image: copy.image } },
      },
      state: "finished",
      answers: {},
      createdAt: at,
      updatedAt: at,
    })
    .run();
  tool()
    .insert(restoredDatabases)
    .values({
      id: RESTORE,
      databaseId: ORIGINAL,
      name: COPY,
      platformRef: copy.ref,
      target: before(30).toISOString(),
      image: null,
      state: "restored",
      summary: {
        tables: [],
        moreTables: 0,
        partial: false,
        keptOff: [],
        secretCommands: ["ssl_passphrase_command"],
        leftOutVariables: ["LD_PRELOAD"],
        subscriptions: [{ database: "shop", subscription: "feed" }],
        moreSubscriptions: 0,
      },
      keepUntil: null,
      createdAt: at,
      updatedAt: at,
    })
    .run();

  await storage.put(
    agentKey(AGENT),
    certifyAgent(
      { agent: AGENT, signingKey: signingKey.verifyingKey, issued: before(120) },
      deriveCertificationKey(master.privateKey),
    ),
  );
  const chain = chainId("c1");
  const chainKey = await ageStreamEncryption.generateKeyPair();
  const sealed = await sealChainKey(ageStreamEncryption, chainKey.privateKey, master.publicKey);
  await storage.put(sealedKeyKey(AGENT, ORIGINAL, chain), sealed);
  const content = new Uint8Array([1, 2, 3]);
  const object = { size: 3, digest: digestOf(content), encryptedWith: chain };
  const position = (step: number) => logPosition(`${LINEAGE}/${String(step).padStart(12, "0")}`);
  const entries: IndexEntry[] = [
    {
      place: "backup",
      number: 0,
      kind: "full",
      form: "physical",
      start: position(0),
      end: position(5),
      times: timeRange(before(60), before(58)),
      ...object,
    },
    { place: "basis", number: 0, ...object },
  ];
  await storage.put(backupKey(AGENT, ORIGINAL, chain, 0), content);
  await storage.put(basisKey(AGENT, ORIGINAL, chain, 0), content);
  for (let minute = 0; minute < 59; minute++) {
    const name = `seg-${String(minute).padStart(6, "0")}`;
    await storage.put(segmentKey(AGENT, ORIGINAL, LINEAGE, name, chain), content);
    const received = timeRange(before(60 - minute), before(59 - minute));
    entries.push({
      place: "segment",
      name,
      start: position(minute * 10),
      end: position(minute * 10 + 10),
      received,
      changes: received,
      ...object,
    });
  }
  const writer = ChainIndexWriter.start(
    { agent: AGENT, database: ORIGINAL, chain },
    {
      engine: { name: engine.name, version: "1" },
      lineage: LINEAGE,
      chainKey: chainKey.publicKey,
      sealedKey: { size: sealed.length, digest: digestOf(sealed) },
      databaseName: "orders",
    },
    signingKey,
  );
  const part = writer.write(entries, before(1));
  await storage.put(part.key, part.bytes);
  await agentWrites([{ database: ORIGINAL, chains: [{ chain, parts: 1 }], lastUpload: before(1) }]);
  const handed = await ada.browser.post(`/api/agents/${AGENT}/signing-key`, { key: signingKey.toText().reveal() });
  expect(handed.status).toBe(200);
  return { original: original.ref, copy: copy.ref };
}

/** Plans the check of a copy back of the copy and runs it to its end. */
async function checked(): Promise<string> {
  const planned = await ada.browser.post(`/api/restored/${RESTORE}/copy-back-check`, {});
  expect(planned.status, await planned.clone().text()).toBe(201);
  const { procedureId: id } = (await planned.json()) as { procedureId: string };
  expect((await run(id)).state).toBe("finished");
  return id;
}

async function planRepoint(stopOriginal = true): Promise<{ procedureId: string; databaseId: string }> {
  const planned = await ada.browser.post(`/api/restored/${RESTORE}/repoint`, { stopOriginal }, await confirmed(ada));
  expect(planned.status, await planned.clone().text()).toBe(201);
  return (await planned.json()) as { procedureId: string; databaseId: string };
}

/** Everything the server kept and logged of the procedures, which holds no secret. */
function kept(): string {
  return JSON.stringify([tool().select().from(procedures).all(), auditRows()]);
}

describe("copying a restored database back into its original", () => {
  it("checks first, then copies back what the check found, once the person typed the original's name", async () => {
    await restoredNextToTheOriginal();
    const check = await checked();
    const found = await view(check);
    expect(found).toMatchObject({ kind: "copy-back-check", steps: ["check"], restored: { id: RESTORE } });
    expect((found.detail as { check: CopyBackCheck }).check).toEqual(FAKE_COPY_BACK_FINDINGS);
    // The check ran beside the agent's other procedures, and changed nothing in the registry.
    expect((await restoredCopy()).state).toBe("restored");

    // Planned with a passkey: destructive.
    expect(await code(await ada.browser.post(`/api/procedures/${check}/copy-back`, { copyAgain: false }))).toBe(
      "confirmation_required",
    );
    const planned = await ada.browser.post(
      `/api/procedures/${check}/copy-back`,
      { copyAgain: false },
      await confirmed(ada),
    );
    expect(planned.status, await planned.clone().text()).toBe(201);
    const { procedureId: id } = (await planned.json()) as { procedureId: string };
    expect((await restoredCopy()).switchover).toEqual({ id, kind: "copy-back" });
    // One switchover at a time on a copy, and no discard meanwhile.
    expect(await code(await ada.browser.post(`/api/restored/${RESTORE}/copy-back-check`, {}))).toBe("restored_busy");
    expect(
      await code(
        await ada.browser.post(`/api/restored/${RESTORE}/discard`, { confirmation: COPY }, await confirmed(ada)),
      ),
    ).toBe("restored_busy");

    // Its first run stops before anything, with the warnings the person reads before typing the name.
    const unconfirmed = await run(id);
    expect(unconfirmed.state).toBe("unconfirmed");
    const detail = unconfirmed.detail as { expected: string; warnings: { kind: string }[] };
    expect(detail.expected).toBe("orders");
    expect(detail.warnings.map((warning) => warning.kind)).toEqual([
      "later-writes-lost",
      "writes-during-check-lost",
      "copy-back-size",
      "instance-kept",
    ]);
    expect(await code(await confirm(id, "billing"))).toBe("confirmation_mismatch");
    expect((await view(id)).finished).toEqual([]);
    expect((await confirm(id, "orders")).status).toBe(202);

    await report(id, "stop-applications");
    const done = await report(id, "restart-applications");
    expect(done.state, JSON.stringify(done.detail)).toBe("finished");
    // The agent is asked for a full backup of the original, once: its content was replaced.
    expect(agentDatabases()).toEqual([
      expect.objectContaining({ id: ORIGINAL, abandoned: false, fullBackupRequest: `copy-back-${id}` }),
    ]);
    // The copy stays, restored, for the person to discard when they choose; the original stays protected.
    expect((await restoredCopy()).state).toBe("restored");
    expect(protectedState(ORIGINAL)).toBe("protected");
    for (const secret of SECRETS) expect(kept()).not.toContain(secret);
  });

  it("names its author and subject, lists the clients its check found when it asks to stop the applications, and keeps when it finished", async () => {
    const sessions = [
      { database: "orders", account: "shop", application: "storefront", client: "10.0.0.4" },
      { database: "orders", account: "shop", application: "", client: "10.0.0.5" },
    ];
    engine.findings = { ...FAKE_COPY_BACK_FINDINGS, sessions };
    await restoredNextToTheOriginal();
    const check = await checked();
    // The copy runs on its original's server, the agent's, which the registry names "server" here.
    expect(await view(check)).toMatchObject({
      createdBy: { id: ada.id },
      subject: { database: "orders", server: "server" },
      restored: { server: "server" },
      finishedAt: clock.now().toISOString(),
    });
    const planned = await ada.browser.post(
      `/api/procedures/${check}/copy-back`,
      { copyAgain: false },
      await confirmed(ada),
    );
    const { procedureId: id } = (await planned.json()) as { procedureId: string };
    expect((await run(id)).state).toBe("unconfirmed");
    expect((await confirm(id, "orders")).status).toBe(202);
    const asked = await view(id);
    expect(asked).toMatchObject({ state: "awaiting-person", finishedAt: null, subject: { database: "orders" } });
    // The clients as the check found them, frozen in the copy back: not read again.
    expect(asked.pending).toEqual({
      kind: "act",
      phase: "run",
      step: "stop-applications",
      action: { kind: "stop-applications", database: "orders" },
      connected: sessions,
    });
    await report(id, "stop-applications");
    expect((await view(id)).pending).not.toHaveProperty("connected");
    const done = await report(id, "restart-applications");
    expect(done).toMatchObject({ state: "finished", finishedAt: clock.now().toISOString() });
    // The removal of an account leaves its procedures without an author (`ON DELETE SET NULL`).
    tool().update(procedures).set({ createdBy: null }).where(eq(procedures.id, id)).run();
    expect((await view(id)).createdBy).toBeNull();
  });

  it("is refused when the check found it impossible, or did not finish", async () => {
    await restoredNextToTheOriginal();
    engine.findings = { ...FAKE_COPY_BACK_FINDINGS, onlyOriginal: ["archive"] };
    const check = await checked();
    const refused = await ada.browser.post(
      `/api/procedures/${check}/copy-back`,
      { copyAgain: false },
      await confirmed(ada),
    );
    expect(await code(refused)).toBe("databases_differ");

    // What the copy itself would refuse is refused here too, before the person types anything.
    const versions = { name: "series", created: "2", update: "UPDATE series" };
    const databases = [{ name: "app", restored: "1" }];
    for (const [findings, copyAgain, expected] of [
      [{ outdatedTool: { name: "dump-tool", release: "3.2", needed: "3.6" } }, false, "tool_outdated"],
      [{ addOnVersions: { ...versions, databases } }, false, "add_on_versions_differ"],
      // A database already copied back, copied again as the person asks.
      [{ addOnVersions: { ...versions, databases }, alreadyCopied: ["app"] }, true, "add_on_versions_differ"],
    ] as const) {
      engine.findings = { ...FAKE_COPY_BACK_FINDINGS, ...findings };
      const again = await ada.browser.post(
        `/api/procedures/${await checked()}/copy-back`,
        { copyAgain },
        await confirmed(ada),
      );
      expect(await code(again)).toBe(expected);
    }

    const planned = await ada.browser.post(`/api/restored/${RESTORE}/copy-back-check`, {});
    const { procedureId: unfinished } = (await planned.json()) as { procedureId: string };
    const early = await ada.browser.post(
      `/api/procedures/${unfinished}/copy-back`,
      { copyAgain: false },
      await confirmed(ada),
    );
    expect(await code(early)).toBe("check_not_finished");
  });

  it("takes the agent's turn, where its check does not", async () => {
    await restoredNextToTheOriginal();
    const deactivate = async (): Promise<Response> =>
      ada.browser.post(`/api/protections/${ORIGINAL}/deactivation`, { removeSettings: false }, await confirmed(ada));
    // The check deploys nothing: a procedure on the agent is planned beside it, then given up.
    const planned = await ada.browser.post(`/api/restored/${RESTORE}/copy-back-check`, {});
    const { procedureId: check } = (await planned.json()) as { procedureId: string };
    const beside = await deactivate();
    expect(beside.status).toBe(201);
    const { procedureId: deactivation } = (await beside.json()) as { procedureId: string };
    expect((await ada.browser.post(`/api/procedures/${deactivation}/clean-up`)).status).toBe(202);
    await settled();
    expect((await run(check)).state).toBe("finished");
    // The copy back redeploys the agent: nothing else on it meanwhile.
    const copyBack = await ada.browser.post(
      `/api/procedures/${check}/copy-back`,
      { copyAgain: false },
      await confirmed(ada),
    );
    expect(copyBack.status).toBe(201);
    expect(await code(await deactivate())).toBe("agent_busy");
  });
});

describe("the server of an agent installed by hand, for a switchover that deploys it", () => {
  /** The server the agent's service was last deployed on. */
  const deployedOn = (): ServerRef | undefined => [...platform.agents.values()][0]?.server;
  const registered = (): string | undefined =>
    tool().select().from(agents).where(eq(agents.id, AGENT)).get()?.serverRef;
  const twin = serverRef("s-twin");
  const refusedRun = async (id: string): Promise<unknown> =>
    code(await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false, automatic: false }));

  it("stops a copy back before anything while its name points at no single server, then matches it", async () => {
    await restoredNextToTheOriginal("north");
    const check = await checked();
    platform.servers.set(twin, "north");
    const planned = await ada.browser.post(
      `/api/procedures/${check}/copy-back`,
      { copyAgain: false },
      await confirmed(ada),
    );
    expect(planned.status, await planned.clone().text()).toBe(201);
    const { procedureId: id } = (await planned.json()) as { procedureId: string };
    expect(await refusedRun(id)).toBe("agent_server_unmatched");
    expect(registered()).toBe("by-name:north");
    // Once the name points at one server, the run matches the agent first, and deploys it there.
    platform.servers.delete(twin);
    expect((await run(id)).state).toBe("unconfirmed");
    expect(registered()).toBe("s-north");
    expect((await confirm(id, "orders")).status).toBe(202);
    await report(id, "stop-applications");
    expect((await report(id, "restart-applications")).state).toBe("finished");
    expect(deployedOn()).toBe("s-north");
  });

  it("stops a repoint, then the discard of the working database it leaves, the same way", async () => {
    await restoredNextToTheOriginal("north");
    const { procedureId: id, databaseId: copyId } = await planRepoint(false);
    platform.servers.set(twin, "north");
    expect(await refusedRun(id)).toBe("agent_server_unmatched");
    expect(registered()).toBe("by-name:north");
    platform.servers.delete(twin);
    await run(id);
    expect(registered()).toBe("s-north");
    await confirm(id, "orders");
    expect(deployedOn()).toBe("s-north");
    await agentWrites([{ database: ORIGINAL, chains: [], released: true }]);
    await run(id, true);
    await report(id, "stop-applications");
    await report(id, "repoint-applications");
    await agentWrites([
      { database: ORIGINAL, chains: [], released: true },
      { database: databaseId(copyId), chains: [] },
    ]);
    expect((await run(id, true)).state).toBe("finished");

    // The registry as an installation that went to a key mode without reading the names again leaves it.
    tool().update(agents).set({ serverRef: "by-name:north" }).where(eq(agents.id, AGENT)).run();
    platform.servers.set(twin, "north");
    const planned = await ada.browser.post(
      `/api/restored/${RESTORE}/discard`,
      { confirmation: COPY },
      await confirmed(ada),
    );
    expect(planned.status, await planned.clone().text()).toBe(201);
    const { procedureId: discard } = (await planned.json()) as { procedureId: string };
    expect(await refusedRun(discard)).toBe("agent_server_unmatched");
    platform.servers.delete(twin);
    expect((await run(discard)).state).toBe("waiting");
    expect(registered()).toBe("s-north");
    expect(deployedOn()).toBe("s-north");
  });
});

describe("pointing the applications at a restored database", () => {
  it("makes the copy the protected database, the registry true at each step", async () => {
    const { original } = await restoredNextToTheOriginal();
    const own = await ada.browser.put(`/api/retention/databases/${ORIGINAL}`, { keepDays: 13 }, await confirmed(ada));
    expect(own.status).toBe(204);
    const { procedureId: id, databaseId: copyId } = await planRepoint();
    // The copy holds the same data: it is kept no longer than its original.
    const retention = (await (await ada.browser.get("/api/retention")).json()) as {
      databases: { database: string; ownKeepDays: number | null }[];
    };
    expect(retention.databases.find(({ database }) => database === copyId)?.ownKeepDays).toBe(13);
    // Planned: the copy has its own identifier, the original is being let go, the copy is being repointed to.
    expect(protectedState(copyId)).toBe("activating");
    expect(protectedState(ORIGINAL)).toBe("deactivating");
    expect((await restoredCopy()).state).toBe("repointing");
    // The copy is where its original is, on the platform.
    const places = tool().select({ place: protectedDatabases.place }).from(protectedDatabases).all();
    expect(places).toEqual([{ place: ["project", "environment"] }, { place: ["project", "environment"] }]);
    expect((await view(id)).steps).toEqual([
      "prepare",
      "agent-abandon",
      "abandoned",
      "stop-applications",
      "stop-original",
      "configure-copy",
      "restart-copy",
      "account",
      "repoint-applications",
      "agent-track",
      "tracking",
    ]);

    const unconfirmed = await run(id);
    expect(unconfirmed.state).toBe("unconfirmed");
    const { warnings } = unconfirmed.detail as { warnings: Record<string, unknown>[] };
    expect(warnings.map((warning) => warning.kind)).toEqual([
      "later-writes-lost",
      "writes-during-check-lost",
      "original-abandoned",
      "original-stopped",
      "settings-given-back",
      "kept-off-for-good",
      "first-backup-pending",
    ]);
    // The facts of the restore summary, and the original's latest full backup, which took two minutes.
    expect(warnings[5]).toEqual({
      kind: "kept-off-for-good",
      secretCommands: ["ssl_passphrase_command"],
      leftOutVariables: ["LD_PRELOAD"],
      subscriptions: [{ database: "shop", subscription: "feed" }],
    });
    expect(warnings[6]).toEqual({ kind: "first-backup-pending", fullBackupSeconds: 120 });

    expect((await confirm(id, "orders")).status).toBe(202);
    // The agent abandons the original first, the copy not in its settings yet.
    expect((await view(id)).state).toBe("waiting");
    expect(agentDatabases().map((database) => [database.id, database.abandoned])).toEqual([[ORIGINAL, true]]);
    // Its cleaning up is refused from there on: the original is no longer protected.
    expect(await code(await ada.browser.post(`/api/procedures/${id}/clean-up`))).toBe("procedure_past_agent");

    await agentWrites([{ database: ORIGINAL, chains: [], released: true }]);
    expect((await run(id, true)).state).toBe("awaiting-person");
    // A repoint has no check: no clients come with the request to stop the applications.
    expect((await view(id)).pending).not.toHaveProperty("connected");
    await report(id, "stop-applications");
    // The original is stopped, its data kept, and the copy restarted with what it lacked.
    expect(platform.databases.get(original as never)?.status).toBe("stopped");
    expect((await view(id)).pending?.step).toBe("repoint-applications");
    expect(await report(id, "repoint-applications")).toMatchObject({ state: "waiting" });
    expect(agentDatabases().map((database) => [database.id, database.abandoned])).toEqual([
      [ORIGINAL, true],
      [copyId, false],
    ]);

    await agentWrites([
      { database: ORIGINAL, chains: [], released: true },
      { database: databaseId(copyId), chains: [] },
    ]);
    expect((await run(id, true)).state).toBe("finished");
    expect(protectedState(ORIGINAL)).toBe("abandoned");
    expect(protectedState(copyId)).toBe("protected");
    const working = await restoredCopy();
    expect(working.state).toBe("working");
    // Since when the applications use it: the end of the repoint, which the screens show.
    expect(working.workingSince).toBe((await view(id)).updatedAt);
    for (const secret of SECRETS) expect(kept()).not.toContain(secret);
    expect(auditRows().map((row) => row.action)).toContain("procedure_confirmed");
  });

  it("keeps the original running when the person chose so", async () => {
    const { original } = await restoredNextToTheOriginal();
    const { procedureId: id } = await planRepoint(false);
    expect((await view(id)).steps).not.toContain("stop-original");
    await run(id);
    const { warnings } = (await view(id)).detail as { warnings: { kind: string }[] };
    expect(warnings.map((warning) => warning.kind)).toContain("original-kept-running");
    expect((await confirm(id, "orders")).status).toBe(202);
    await agentWrites([{ database: ORIGINAL, chains: [], released: true }]);
    await run(id, true);
    await report(id, "stop-applications");
    expect(platform.databases.get(original as never)?.status).toBe("running");
  });

  it("resumes where it stopped past the agent, without asking for the name again", async () => {
    const { original } = await restoredNextToTheOriginal();
    const { procedureId: id, databaseId: copyId } = await planRepoint();
    await run(id);
    expect((await confirm(id, "orders")).status).toBe(202);
    await agentWrites([{ database: ORIGINAL, chains: [], released: true }]);
    await run(id, true);
    // The platform fails as the original is stopped: the agent has already let it go.
    let failures = 1;
    platform.beforePart = (kind) => {
      if (kind === "stop-database" && failures-- > 0) throw new Error("The platform is down.");
    };
    expect(await report(id, "stop-applications")).toMatchObject({ state: "interrupted", detail: { phase: "run" } });
    expect(platform.databases.get(original as never)?.status).toBe("running");
    // The registry says where it stopped; only going on gives a protected database again.
    expect(protectedState(ORIGINAL)).toBe("deactivating");
    expect(protectedState(copyId)).toBe("activating");
    expect((await restoredCopy()).state).toBe("repointing");
    expect(await code(await ada.browser.post(`/api/procedures/${id}/clean-up`))).toBe("procedure_past_agent");
    // A typed name is asked for once: the run goes on without it, and a second confirmation is refused.
    expect(await code(await confirm(id, "orders"))).toBe("procedure_not_unconfirmed");
    expect((await run(id)).pending?.step).toBe("repoint-applications");
    expect(platform.databases.get(original as never)?.status).toBe("stopped");
    // The steps already done are not done again: the person stopped the applications once.
    expect((await view(id)).finished.filter((step) => step.id === "stop-applications")).toHaveLength(1);
    await report(id, "repoint-applications");
    await agentWrites([
      { database: ORIGINAL, chains: [], released: true },
      { database: databaseId(copyId), chains: [] },
    ]);
    expect((await run(id, true)).state).toBe("finished");
    expect(protectedState(copyId)).toBe("protected");
    expect(auditRows().filter((row) => row.action === "procedure_confirmed")).toHaveLength(1);
  });

  it("puts the registry back when cleaned up before the agent abandoned the original", async () => {
    await restoredNextToTheOriginal();
    const { procedureId: id, databaseId: copyId } = await planRepoint();
    await run(id);
    expect((await ada.browser.post(`/api/procedures/${id}/clean-up`)).status).toBe(202);
    await settled();
    expect((await view(id)).state).toBe("cleaned-up");
    expect(protectedState(copyId)).toBeUndefined();
    expect(protectedState(ORIGINAL)).toBe("protected");
    expect((await restoredCopy()).state).toBe("restored");
  });

  it("leaves a working database whose discard has the agent abandon it first", async () => {
    await restoredNextToTheOriginal();
    const { procedureId: id, databaseId: copyId } = await planRepoint(false);
    await run(id);
    await confirm(id, "orders");
    await agentWrites([{ database: ORIGINAL, chains: [], released: true }]);
    await run(id, true);
    await report(id, "stop-applications");
    await report(id, "repoint-applications");
    await agentWrites([
      { database: ORIGINAL, chains: [], released: true },
      { database: databaseId(copyId), chains: [] },
    ]);
    expect((await run(id, true)).state).toBe("finished");

    const planned = await ada.browser.post(
      `/api/restored/${RESTORE}/discard`,
      { confirmation: COPY },
      await confirmed(ada),
    );
    expect(planned.status, await planned.clone().text()).toBe(201);
    const { procedureId: discard } = (await planned.json()) as { procedureId: string };
    expect((await view(discard)).steps).toEqual(["agent", "abandoned", "delete"]);
    expect(protectedState(copyId)).toBe("deactivating");
    // It takes the agent's turn.
    const busy = await ada.browser.post(
      `/api/protections/${copyId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    expect(await code(busy)).toBe("database_not_found");

    const unconfirmed = await run(discard);
    expect(unconfirmed.state).toBe("waiting");
    expect(agentDatabases().find((database) => database.id === copyId)?.abandoned).toBe(true);
    await agentWrites([
      { database: ORIGINAL, chains: [], released: true },
      { database: databaseId(copyId), chains: [], released: true },
    ]);
    const ended = await run(discard, true);
    expect(ended.state, JSON.stringify(ended.detail)).toBe("finished");
    expect(protectedState(copyId)).toBe("abandoned");
    expect((await restoredCopy()).state).toBe("discarded");
  });
});
