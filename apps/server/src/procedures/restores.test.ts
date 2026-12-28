import {
  AccessDeniedError,
  ageStreamEncryption,
  agentId,
  agentKey,
  backupKey,
  basisKey,
  certifyAgent,
  chainId,
  ChainIndexWriter,
  databaseId,
  type DatabaseAccess,
  deriveCertificationKey,
  digestOf,
  type IndexEntry,
  type JobTask,
  type KeyPair,
  lineage,
  logPosition,
  handleKey,
  restoredName,
  procedureId,
  RESTORE_FETCH_VARIABLES,
  type RestoreInputs,
  Secret,
  sealChainKey,
  sealedKeyKey,
  segmentKey,
  SigningKey,
  stateKey,
  timeRange,
  unsealChainKey,
  writeAgentState,
} from "@pitrus/core";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeEngine, FakeInterruption, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE as TOOL_DATA } from "../database/database.module.js";
import { agents, procedures, protectedDatabases } from "../database/schema.js";
import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  type Admin,
} from "../keys/keys.test-support.js";
import { app, auditRows, clock, startServerWithPorts, stopServer } from "../server.test-support.js";
import { minute } from "./procedures.controller.js";
import type { ProcedurePorts } from "./ports.js";
import { ProceduresService, type ProcedureView, type RestoredView, stepsOf } from "./procedures.service.js";

// Restoring a protected database to a minute, then discarding the copy (docs/adr/0033), through the API, on the fake
// platform and engine of the core and a repository written in memory as an agent writes it: a chain whose sealed key
// the test opens with the master key, as the browser does.

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const STORAGE_SECRET = "storage-secret-of-the-test-0123456789";
const MAIN_PASSWORD = "main-password-of-the-test-0123456789";
const AGENT = agentId("agent-test1");
const DATABASE = databaseId("db-orders");
const LINEAGE = lineage("1");
const TAB = "\t";
/** What the person read of the original on the platform, in manual mode. */
const MANUAL_DETAILS = {
  ref: "database-1",
  name: "orders",
  image: "fake-database:1",
  server: "server-1",
  placeRef: null,
  host: "orders",
  port: 5432,
  mainUser: "main",
  dataPath: "/data",
  dataVolumes: ["orders-data"],
  command: null,
  arguments: [],
  onPlatformNetwork: true,
};

/** The engine of the tests, whose summary task prints two tables as the real one does. */
class SummarizingEngine extends FakeEngine {
  override restoreSummary(database: DatabaseAccess): JobTask {
    return {
      ...super.restoreSummary(database),
      script: [
        `echo 'pitrus-summary-start${TAB}1'`,
        `echo 'pitrus-kept-off${TAB}archive_mode${TAB}off${TAB}no archiving'`,
        `echo 'pitrus-summary${TAB}shop${TAB}public${TAB}orders${TAB}42'`,
        `echo 'pitrus-summary${TAB}shop${TAB}public${TAB}remote${TAB}'`,
        `echo 'pitrus-more-tables${TAB}4200'`,
        `echo 'pitrus-summary-end${TAB}1'`,
      ].join("\n"),
    };
  }
}

let engine: SummarizingEngine;
let platform: FakePlatform;
let storage: MemoryObjectStorage;
let ada: Admin;
let master: KeyPair;
/** The keys of the objects the restore's download task was asked for. */
let fetched: string[];
let ports: ProcedurePorts;

/** The most lines of a job's logs Dokploy gives at once: it refuses a request for more. */
const PLATFORM_LOG_LINES = 10_000;

/** The fake platform, whose sessions refuse to read more lines of logs than Dokploy gives, as Dokploy does. */
function withLogLimit(fake: FakePlatform): FakePlatform {
  return new Proxy(fake, {
    get: (target, property) => {
      if (property !== "open") return Reflect.get(target, property, target) as unknown;
      return (apiKey: Secret) => {
        const session = target.open(apiKey);
        return new Proxy(session, {
          get: (inner, name) => {
            if (name === "readJobLogs") {
              return (job: Parameters<typeof session.readJobLogs>[0], task: string, lines: number) =>
                lines > PLATFORM_LOG_LINES
                  ? Promise.reject(new Error("Input validation failed"))
                  : session.readJobLogs(job, task, lines);
            }
            const value = Reflect.get(inner, name, inner) as unknown;
            return typeof value === "function" ? (value as (...items: unknown[]) => unknown).bind(inner) : value;
          },
        });
      };
    },
  });
}

beforeEach(async () => {
  engine = new SummarizingEngine();
  fetched = [];
  storage = new MemoryObjectStorage();
  platform = new FakePlatform({
    engine,
    apiKey: Secret.of(PLATFORM_KEY),
    agentCommand: (command, task, work) => {
      if (command !== "restore-fetch") return 127;
      // The inputs the restore wrote to the repository, refused unless they are those the job's definition names.
      const given = (name: string) => task.variables.find((variable) => variable.name === name)?.value;
      const key = given(RESTORE_FETCH_VARIABLES.inputsKey);
      const bytes = typeof key === "string" ? storage.peek(key) : undefined;
      if (bytes === undefined || digestOf(bytes) !== given(RESTORE_FETCH_VARIABLES.inputsDigest)) return 2;
      const inputs = JSON.parse(new TextDecoder().decode(bytes)) as RestoreInputs;
      for (const object of inputs.objects) {
        work.set(object.file, "decrypted");
        fetched.push(object.key);
      }
      return 0;
    },
  });
  ports = { platform: () => withLogLimit(platform), engine, storage: () => storage };
  await startServerWithPorts(ports);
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

async function run(id: string): Promise<ProcedureView> {
  const response = await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false });
  expect(
    response.status,
    JSON.stringify(
      await response
        .clone()
        .json()
        .catch(() => null),
    ),
  ).toBe(202);
  await settled();
  return view(id);
}

/** A minute before the clock of the tests, at 10:00 UTC. */
function before(minutes: number): Date {
  return new Date(clock.now().getTime() - minutes * 60_000);
}

const position = (at: number) => logPosition(`${LINEAGE}/${String(at).padStart(12, "0")}`);

/**
 * An installation with a sealed platform key handed over and its storage; an agent and a protected database registered
 * as the procedures of S16 leave them; and one chain of that database in the repository, written as the agent writes
 * it: a full backup from 9:00 to 9:02, then a segment a minute up to 9:59, its key sealed to the master key.
 */
async function protectedWithAChain(mode: "sealed" | "manual" = "sealed"): Promise<{ original: string }> {
  const accountKey = await createAccountKey(ada);
  master = await createMasterKey(ada, accountKey);
  const settings = [
    ["/api/settings/platform-access", { mode, panelUrl: mode === "manual" ? null : "https://panel.example.test" }],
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
  ] as const;
  for (const [path, body] of settings) {
    const response = await ada.browser.put(path, body, await confirmed(ada));
    expect(response.status, path).toBe(204);
  }
  if (mode === "sealed") {
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  }
  const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of(MAIN_PASSWORD) });
  const signingKey = SigningKey.generate();
  const at = clock.now().toISOString();
  tool()
    .insert(agents)
    .values({
      id: AGENT,
      resourceName: `pitrus-agent-${AGENT}`,
      serverRef: original.server,
      serverName: "server",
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
      id: DATABASE,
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
  await storage.put(sealedKeyKey(AGENT, DATABASE, chain), sealed);
  const content = new Uint8Array([1, 2, 3]);
  const object = { size: 3, digest: digestOf(content), encryptedWith: chain };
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
  await storage.put(backupKey(AGENT, DATABASE, chain, 0), content);
  await storage.put(basisKey(AGENT, DATABASE, chain, 0), content);
  for (let minute = 0; minute < 59; minute++) {
    const name = `seg-${String(minute).padStart(6, "0")}`;
    await storage.put(segmentKey(AGENT, DATABASE, LINEAGE, name, chain), content);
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
    { agent: AGENT, database: DATABASE, chain },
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
  await storage.put(
    stateKey(AGENT, 1),
    writeAgentState(
      {
        agent: AGENT,
        sequence: 1,
        written: before(1),
        databases: [{ database: DATABASE, chains: [{ chain, parts: 1 }], lastUpload: before(1) }],
      },
      signingKey,
    ),
  );
  return { original: original.ref };
}

/** Plans a restore to a minute, as the screen does once the person confirmed it. */
async function planRestore(target: Date, image: string | null = null): Promise<Response> {
  return ada.browser.post(
    "/api/restores",
    { databaseId: DATABASE, target: target.toISOString(), image },
    await confirmed(ada),
  );
}

/** Opens the restore's sealed chain keys with the master key, as the browser does. */
async function openedChainKeys(id: string): Promise<Record<string, string>> {
  const { sealed } = (await (await ada.browser.get(`/api/procedures/${id}/chain-keys`)).json()) as {
    sealed: Record<string, string>;
  };
  const keys: Record<string, string> = {};
  for (const [chain, text] of Object.entries(sealed)) {
    const key = await unsealChainKey(
      ageStreamEncryption,
      new Uint8Array(Buffer.from(text, "base64")),
      master.privateKey,
    );
    keys[chain] = key.reveal();
  }
  return keys;
}

/** Opens the restore's chain keys and hands them over. */
async function handOverChainKeys(id: string): Promise<void> {
  const keys = await openedChainKeys(id);
  expect((await ada.browser.post(`/api/procedures/${id}/chain-keys`, { keys })).status).toBe(200);
}

async function restored(): Promise<RestoredView[]> {
  return ((await (await ada.browser.get("/api/restored")).json()) as { restored: RestoredView[] }).restored;
}

describe("restoring a database to a minute and discarding the copy", () => {
  it("shows the inputs left in the bucket when its key may not delete them", async () => {
    await protectedWithAChain();
    const planned = await planRestore(before(30));
    const { procedureId: id } = (await planned.json()) as { procedureId: string };
    await handOverChainKeys(id);
    const remove = storage.delete.bind(storage);
    vi.spyOn(storage, "delete").mockImplementation((key) =>
      key.startsWith("restores/") ? Promise.reject(new AccessDeniedError("refused")) : remove(key),
    );
    const finished = await run(id);
    expect(finished, JSON.stringify(finished.detail)).toMatchObject({ state: "finished" });
    expect(finished.finished).toContainEqual({ id: "remove-inputs", left: true });
    expect(finished.finished.filter((step) => step.left === true).map((step) => step.id)).toEqual(["remove-inputs"]);
  });

  it("goes from end to end with a sealed platform key, and keeps no secret", async () => {
    await protectedWithAChain();
    const target = before(30);
    // A minute is whole: one with seconds is refused before anything.
    const seconds = await ada.browser.post(
      "/api/restores",
      { databaseId: DATABASE, target: new Date(target.getTime() + 1000).toISOString(), image: null },
      await confirmed(ada),
    );
    expect(await code(seconds)).toBe("invalid_request");
    // Outside the window: before the full backup ended, or ahead of the log.
    expect(await code(await planRestore(before(59)))).toBe("outside_window");
    expect(await code(await planRestore(clock.now()))).toBe("outside_window");
    // Planning is confirmed by a passkey: it reads every backup of the minute.
    expect(
      await code(
        await ada.browser.post("/api/restores", { databaseId: DATABASE, target: target.toISOString(), image: null }),
      ),
    ).toBe("confirmation_required");

    const planned = await planRestore(target);
    expect(planned.status).toBe(201);
    const { procedureId: id, chains } = (await planned.json()) as { procedureId: string; chains: string[] };
    expect(chains).toEqual(["c1"]);
    const ready = await view(id);
    expect(ready).toMatchObject({
      kind: "restore",
      state: "ready",
      steps: ["write-inputs", "create", "fill", "remove-inputs", "start", "open"],
      chainKeys: { needed: true, held: false },
      restored: { state: "restoring", target: target.toISOString(), databaseName: "orders", summary: null },
    });

    // The run needs the chain keys, which only the browser opens.
    expect(await code(await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false }))).toBe(
      "chain_keys_needed",
    );
    const wrong = await ada.browser.post(`/api/procedures/${id}/chain-keys`, {
      keys: { c1: "not a key" },
    });
    expect(await code(wrong)).toBe("wrong_chain_key");
    const other = await ada.browser.post(`/api/procedures/${id}/chain-keys`, {
      keys: { c2: (await ageStreamEncryption.generateKeyPair()).privateKey.reveal() },
    });
    expect(await code(other)).toBe("wrong_chain_key");
    // A key, but not the one of its chain: refused before any job reads with it.
    const mismatched = await ada.browser.post(`/api/procedures/${id}/chain-keys`, {
      keys: { c1: (await ageStreamEncryption.generateKeyPair()).privateKey.reveal() },
    });
    expect(await code(mismatched)).toBe("wrong_chain_key");
    await handOverChainKeys(id);
    expect((await view(id)).chainKeys).toEqual({ needed: true, held: true });

    const finished = await run(id);
    expect(finished, JSON.stringify(finished.detail)).toMatchObject({ state: "finished" });
    expect(fetched.length).toBeGreaterThan(0);
    // Past the job that read the chains, their keys are forgotten.
    expect(finished.chainKeys?.held ?? false).toBe(false);
    // The copy is next to the original, which is untouched; the summary was read before its last job went.
    const copy = [...platform.databases.values()].find((database) => database.name === restoredName(procedureId(id)));
    expect(copy?.status).toBe("running");
    expect(platform.jobs.size).toBe(0);
    const [listed] = await restored();
    expect(listed).toMatchObject({
      id,
      state: "restored",
      name: restoredName(procedureId(id)),
      summary: {
        tables: [
          { database: "shop", schema: "public", table: "orders", rows: 42 },
          { database: "shop", schema: "public", table: "remote" },
        ],
        keptOff: [{ setting: "archive_mode", value: "off" }],
        // The tables the task counted without listing them, with those past the ones the server keeps: none here.
        moreTables: 4200,
        partial: false,
      },
    });
    // Kept a week by default, then a week from now when the person asks; nothing is deleted by it.
    expect(new Date(listed?.keepUntil ?? 0).getTime() - clock.now().getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    clock.advance(10 * 60 * 1000);
    const kept = (await (await ada.browser.post(`/api/restored/${id}/keep`, {})).json()) as { keepUntil: string };
    expect(new Date(kept.keepUntil).getTime() - clock.now().getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    expect(copy?.status).toBe("running");

    // Discarding is destructive: its name typed, and a passkey.
    expect(
      await code(
        await ada.browser.post(`/api/restored/${id}/discard`, { confirmation: "orders" }, await confirmed(ada)),
      ),
    ).toBe("confirmation_mismatch");
    expect(
      await code(await ada.browser.post(`/api/restored/${id}/discard`, { confirmation: listed?.name ?? "" })),
    ).toBe("confirmation_required");
    const discard = await ada.browser.post(
      `/api/restored/${id}/discard`,
      { confirmation: listed?.name ?? "" },
      await confirmed(ada),
    );
    expect(discard.status).toBe(201);
    const { procedureId: discardId } = (await discard.json()) as { procedureId: string };
    expect((await restored())[0]).toMatchObject({ state: "discarding", discard: discardId });
    expect(await run(discardId)).toMatchObject({ kind: "discard", state: "finished", steps: ["delete"] });
    expect([...platform.databases.values()].some((database) => database.name === restoredName(procedureId(id)))).toBe(
      false,
    );
    expect([...platform.databases.values()].some((database) => database.name === "orders")).toBe(true);
    expect((await restored())[0]).toMatchObject({ state: "discarded", discard: discardId });

    // No secret in the tool data or the audit log; the audit log says who restored what, to which minute.
    const kept_ = JSON.stringify([tool().select().from(procedures).all(), auditRows()]);
    for (const secret of [PLATFORM_KEY, STORAGE_SECRET, MAIN_PASSWORD]) expect(kept_).not.toContain(secret);
    expect(kept_).not.toContain("AGE-SECRET-KEY");
    expect(auditRows().map((row) => row.action)).toEqual(
      expect.arrayContaining(["procedure_planned", "chain_keys_handed_over", "restored_database_kept"]),
    );
    expect(auditRows().find((row) => row.action === "procedure_planned")?.details).toMatchObject({
      kind: "restore",
      target: target.toISOString(),
    });
  });

  it("runs past the job that reads the chains without the keys, and cleans up a stopped restore with its copy", async () => {
    await protectedWithAChain();
    const { procedureId: id } = (await (await planRestore(before(30))).json()) as { procedureId: string };
    await handOverChainKeys(id);
    // Stopped once the copy is filled, before its job is deleted: the next run needs no chain key any more, and the
    // clean-up deletes the job on its server, which the plan names though it reads nothing of the original.
    platform.beforePart = (kind) => {
      if (kind === "delete-job") throw new FakeInterruption();
    };
    const stopped = await run(id);
    expect(stopped.state).toBe("interrupted");
    platform.beforePart = undefined;
    const progress = tool().select().from(procedures).where(eq(procedures.id, id)).get()?.progress as {
      finished: { id: string }[];
    } | null;
    expect(progress?.finished.map((step) => step.id)).toContain("fill");
    expect(platform.jobs.size).toBe(1);
    // The chains read, their keys are forgotten at once, not at the end of the session's lifetime.
    expect((await view(id)).chainKeys).toEqual({ needed: false, held: false });
    // Handed over again, they are refused: no step reads them any more.
    const late = await ada.browser.post(`/api/procedures/${id}/chain-keys`, { keys: await openedChainKeys(id) });
    expect(await code(late)).toBe("chain_keys_not_needed");
    expect((await view(id)).chainKeys).toEqual({ needed: false, held: false });
    // The session's secrets expire; the platform key is handed over again, and no chain key.
    clock.advance(16 * 60 * 1000);
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
    expect((await view(id)).chainKeys).toEqual({ needed: false, held: false });
    // Cleaned up: the jobs and the copy go, without any chain key.
    const cleaning = await ada.browser.post(`/api/procedures/${id}/clean-up`, {});
    expect(cleaning.status).toBe(202);
    await settled();
    expect((await view(id)).state).toBe("cleaned-up");
    expect([...platform.databases.values()].some((database) => database.name === restoredName(procedureId(id)))).toBe(
      false,
    );
    expect(platform.jobs.size).toBe(0);
    expect((await restored())[0]).toMatchObject({ state: "discarded" });
  });

  it("runs beside a procedure on the agent, and reads the window the monitoring verified", async () => {
    await protectedWithAChain();
    const at = clock.now().toISOString();
    // A deactivation planned on the agent does not hold a restore back.
    tool()
      .insert(procedures)
      .values({
        id: "dbusy",
        kind: "deactivate",
        agentId: AGENT,
        databaseId: DATABASE,
        input: { version: "1", removeSettings: false },
        state: "ready",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    expect((await planRestore(before(30))).status).toBe(201);
    // An object the verification finds missing takes the minutes that need it out of the window.
    for await (const key of storage.list(`${AGENT}/`)) {
      if (key.includes("seg-000040")) await storage.delete(key);
    }
    expect(await code(await planRestore(before(10)))).toBe("outside_window");
    expect((await planRestore(before(25))).status).toBe(201);
  });

  it("asks the person for each step in manual mode, and keeps the summary they copy", async () => {
    await protectedWithAChain("manual");
    const at = clock.now().toISOString();
    tool()
      .insert(procedures)
      .values({
        id: "aactivated",
        kind: "activate",
        agentId: AGENT,
        databaseId: DATABASE,
        input: { version: "1", details: MANUAL_DETAILS },
        state: "finished",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    // The main password is entered by the person for the session: the copy is created with it.
    expect(await code(await planRestore(before(30)))).toBe("main_password_needed");
    const handed = await ada.browser.post(`/api/protections/${DATABASE}/main-password`, { password: MAIN_PASSWORD });
    expect(handed.status).toBe(200);
    const { procedureId: id } = (await (await planRestore(before(30))).json()) as { procedureId: string };
    await handOverChainKeys(id);
    const asked: string[] = [];
    let shown = await run(id);
    for (let round = 0; round < 40 && shown.state === "awaiting-person"; round += 1) {
      const pending = shown.pending as { kind: string; step: string };
      asked.push(`${pending.kind}:${pending.step}`);
      // What the person reads on the platform: the copy it created, then its host name when a step asks again.
      const report =
        pending.kind === "tell"
          ? { host: "restored-copy" }
          : {
              outcome:
                pending.step === "create"
                  ? { database: "database-2", dataVolumes: ["restored-data"], host: "restored-copy", image: "fake:1" }
                  : {},
              ...(pending.step === "open"
                ? { summary: `noise\npitrus-summary${TAB}shop${TAB}public${TAB}orders${TAB}7\n` }
                : {}),
            };
      const reported = await ada.browser.post(`/api/procedures/${id}/answers`, { step: pending.step, report });
      expect(reported.status, pending.step).toBe(204);
      shown = await run(id);
    }
    expect(shown, JSON.stringify(shown.detail)).toMatchObject({ state: "finished" });
    expect(asked).toEqual(expect.arrayContaining(["apply:create", "apply:fill", "apply:start", "apply:open"]));
    expect((await restored())[0]).toMatchObject({
      state: "restored",
      summary: { tables: [{ database: "shop", schema: "public", table: "orders", rows: 7 }] },
    });
    const kept = JSON.stringify([tool().select().from(procedures).all(), auditRows()]);
    expect(kept).not.toContain(MAIN_PASSWORD);
    expect(kept).not.toContain(STORAGE_SECRET);
    expect(kept).not.toContain("pitrus-summary");

    // Discarded by hand: the person is told what to delete, the copy's facts read back from its restore.
    const name = restoredName(procedureId(id));
    const discard = await ada.browser.post(`/api/restored/${id}/discard`, { confirmation: name }, await confirmed(ada));
    const { procedureId: discardId } = (await discard.json()) as { procedureId: string };
    const discardAsked: string[] = [];
    shown = await run(discardId);
    for (let round = 0; round < 10 && shown.state === "awaiting-person"; round += 1) {
      const pending = shown.pending as { kind: string; step: string };
      discardAsked.push(`${pending.kind}:${pending.step}`);
      const reported = await ada.browser.post(`/api/procedures/${discardId}/answers`, {
        step: pending.step,
        report: { outcome: {} },
      });
      expect(reported.status, pending.step).toBe(204);
      shown = await run(discardId);
    }
    expect(shown, JSON.stringify(shown.detail)).toMatchObject({ state: "finished" });
    expect(discardAsked).toEqual(["apply:delete"]);
    // The copy's image and data volume, read back from its restore, are in the plan the person was shown.
    const discardProgress = tool().select().from(procedures).where(eq(procedures.id, discardId)).get()?.progress as {
      known: Record<string, { image?: string; dataVolumes?: string[] }>;
    };
    expect(discardProgress.known[`name:${name}`]).toMatchObject({ image: "fake:1", dataVolumes: ["restored-data"] });
    expect((await restored())[0]).toMatchObject({ state: "discarded" });
  });

  it("keeps apart the facts a step asks for and its report, in manual mode", async () => {
    await protectedWithAChain("manual");
    const at = clock.now().toISOString();
    tool()
      .insert(procedures)
      .values({
        id: "aactivated",
        kind: "activate",
        agentId: AGENT,
        databaseId: DATABASE,
        input: { version: "1", details: MANUAL_DETAILS },
        state: "finished",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    // As Dokploy's adapter asks for the server of a job's database it does not know: here, the copy's data path.
    const describe = platform.describe.bind(platform);
    platform.describe = (step, known) => {
      const instruction = describe(step, known);
      if (step.kind !== "run-job" || known[handleKey(step.job.database)]?.dataPath !== undefined) return instruction;
      return { ...instruction, missing: [...instruction.missing, "dataPath"] };
    };
    const handed = await ada.browser.post(`/api/protections/${DATABASE}/main-password`, { password: MAIN_PASSWORD });
    expect(handed.status).toBe(200);
    const { procedureId: id } = (await (await planRestore(before(30))).json()) as { procedureId: string };
    await handOverChainKeys(id);
    const asked: string[] = [];
    let shown = await run(id);
    for (let round = 0; round < 40 && shown.state === "awaiting-person"; round += 1) {
      const pending = shown.pending as { kind: string; step: string };
      asked.push(`${pending.kind}:${pending.step}`);
      const report =
        pending.kind === "tell"
          ? { dataPath: "/restored" }
          : {
              outcome:
                pending.step === "create"
                  ? { database: "database-2", dataVolumes: ["restored-data"], host: "restored-copy", image: "fake:1" }
                  : {},
            };
      const reported = await ada.browser.post(`/api/procedures/${id}/answers`, { step: pending.step, report });
      expect(reported.status, pending.step).toBe(204);
      shown = await run(id);
    }
    expect(shown, JSON.stringify(shown.detail)).toMatchObject({ state: "finished" });
    // The facts told first, then the step itself, which its report answers: never the facts for it.
    expect(asked.slice(0, 3)).toEqual(["apply:create", "tell:fill", "apply:fill"]);
  });

  it("refuses a restore the core would refuse, before any key is opened", async () => {
    await protectedWithAChain();
    const original = [...platform.databases.values()].find((database) => database.name === "orders");
    if (original === undefined) throw new Error("No original.");
    original.onPlatformNetwork = false;
    expect(await code(await planRestore(before(30)))).toBe("detached_database");
  });

  it("serves the sealed keys as the repository holds them, checked against the index", async () => {
    await protectedWithAChain();
    const { procedureId: id } = (await (await planRestore(before(30))).json()) as { procedureId: string };
    const { sealed } = (await (await ada.browser.get(`/api/procedures/${id}/chain-keys`)).json()) as {
      sealed: Record<string, string>;
    };
    const held = await storage.get(sealedKeyKey(AGENT, DATABASE, chainId("c1")));
    const chunks: Uint8Array[] = [];
    for await (const chunk of held?.content ?? []) chunks.push(chunk);
    expect(Buffer.from(sealed.c1 ?? "", "base64")).toEqual(Buffer.concat(chunks));
    // Changed in the bucket, it is refused.
    await storage.put(sealedKeyKey(AGENT, DATABASE, chainId("c1")), new Uint8Array([9, 9, 9]));
    expect(await code(await ada.browser.get(`/api/procedures/${id}/chain-keys`))).toBe("storage_unreachable");
  });
});

/** The facts a person reads on the platform of the restored database, by the names a step asks for. */
const RESTORED_FACTS: Record<string, unknown> = {
  ref: "database-2",
  database: "database-2",
  host: "restored-copy",
  server: "server-1",
  image: "fake:1",
  dataVolumes: ["restored-data"],
};

/** Answers every step of manual mode a procedure shows, as the person, until it waits for nothing more of them. */
async function answerEveryStep(id: string, shown: ProcedureView, stopAt?: string): Promise<ProcedureView> {
  let current = shown;
  for (let round = 0; round < 40 && current.state === "awaiting-person"; round += 1) {
    const pending = current.pending as { kind: string; step: string; facts?: string[]; asks?: string[] };
    if (pending.step === stopAt) return current;
    const report =
      pending.kind === "tell"
        ? Object.fromEntries((pending.facts ?? []).map((fact) => [fact, RESTORED_FACTS[fact]]))
        : { outcome: Object.fromEntries((pending.asks ?? []).map((ask) => [ask, RESTORED_FACTS[ask]])) };
    const reported = await ada.browser.post(`/api/procedures/${id}/answers`, { step: pending.step, report });
    expect(reported.status, pending.step).toBe(204);
    current = (current.detail as { phase?: string } | null)?.phase === "clean-up" ? await cleanUp(id) : await run(id);
  }
  return current;
}

async function cleanUp(id: string): Promise<ProcedureView> {
  const response = await ada.browser.post(`/api/procedures/${id}/clean-up`, {});
  expect(
    response.status,
    JSON.stringify(
      await response
        .clone()
        .json()
        .catch(() => null),
    ),
  ).toBe(202);
  await settled();
  return view(id);
}

/** The restored copy of a restore on the fake platform, if any. */
function copyOf(id: string) {
  return [...platform.databases.values()].find((database) => database.name === restoredName(procedureId(id)));
}

async function plannedRestore(target = before(30)): Promise<string> {
  const planned = await planRestore(target);
  expect(planned.status, JSON.stringify(await planned.clone().json())).toBe(201);
  return ((await planned.json()) as { procedureId: string }).procedureId;
}

describe("the original of a restore in manual mode", () => {
  /** A finished procedure of the database, as the procedures of S16 leave it, a minute after the last. */
  function finished(id: string, kind: "activate" | "deactivate", input: Record<string, unknown>, minute: number): void {
    const at = new Date(clock.now().getTime() + minute * 60_000).toISOString();
    tool()
      .insert(procedures)
      .values({
        id,
        kind,
        agentId: AGENT,
        databaseId: DATABASE,
        input,
        state: "finished",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }

  /** The start-up arguments a restore planned now gives its copy, from the original as the server knows it. */
  async function restoredArguments(): Promise<readonly string[]> {
    const id = await plannedRestore();
    const input = tool().select().from(procedures).where(eq(procedures.id, id)).get()?.input as {
      original: { startup: { arguments: string[] } };
    };
    await cleanUp(id);
    return input.original.startup.arguments;
  }

  it("has the arguments its activation added, until a deactivation removes them", async () => {
    await protectedWithAChain("manual");
    const details = { ...MANUAL_DETAILS, arguments: ["--port=5433"] };
    finished("aactivated", "activate", { version: "1", details, configured: ["--wal=logical"] }, -2);
    expect(
      (await ada.browser.post(`/api/protections/${DATABASE}/main-password`, { password: MAIN_PASSWORD })).status,
    ).toBe(200);
    // What the person read before the activation, then what its configure step had them add.
    expect(await restoredArguments()).toEqual(["--port=5433", "--wal=logical"]);
    // A deactivation that kept the settings leaves them; one that removed them takes them away.
    finished("adeactivatedkept", "deactivate", { version: "1", removeSettings: false }, -1);
    expect(await restoredArguments()).toEqual(["--port=5433", "--wal=logical"]);
    finished("adeactivated", "deactivate", { version: "1", removeSettings: true }, 0);
    expect(await restoredArguments()).toEqual(["--port=5433"]);
  });
});

describe("cleaning up a restore", () => {
  it("needs nothing of the original in manual mode, once the session's secrets expired", async () => {
    await protectedWithAChain("manual");
    const at = clock.now().toISOString();
    tool()
      .insert(procedures)
      .values({
        id: "aactivated",
        kind: "activate",
        agentId: AGENT,
        databaseId: DATABASE,
        input: { version: "1", details: MANUAL_DETAILS },
        state: "finished",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    expect(
      (await ada.browser.post(`/api/protections/${DATABASE}/main-password`, { password: MAIN_PASSWORD })).status,
    ).toBe(200);
    const id = await plannedRestore();
    await handOverChainKeys(id);
    // Stopped once the copy is created, on the step that fills it.
    const stopped = await answerEveryStep(id, await run(id), "fill");
    expect(stopped.pending).toMatchObject({ kind: "apply", step: "fill" });
    // The main password and the chain keys expire with the session's secrets: the clean-up needs neither.
    clock.advance(16 * 60 * 1000);
    const cleaned = await answerEveryStep(id, await cleanUp(id));
    expect(cleaned, JSON.stringify(cleaned.detail)).toMatchObject({ state: "cleaned-up" });
    expect((await restored())[0]).toMatchObject({ state: "discarded" });
  });

  it("needs nothing of the original with a key, once it was detached, then deleted", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    await handOverChainKeys(id);
    platform.beforePart = (kind) => {
      if (kind === "start-database") throw new FakeInterruption();
    };
    expect((await run(id)).state).toBe("interrupted");
    platform.beforePart = undefined;
    const [ref, original] = [...platform.databases].find(([, database]) => database.name === "orders") ?? [];
    if (ref === undefined || original === undefined) throw new Error("No original.");
    original.onPlatformNetwork = false;
    // A run is refused, the copy's start-up read from the plan but the original out of reach of its jobs no more.
    platform.databases.delete(ref);
    expect(await code(await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false }))).toBe(
      "database_not_on_platform",
    );
    expect((await cleanUp(id)).state).toBe("cleaned-up");
    expect(copyOf(id)).toBeUndefined();
    expect(platform.jobs.size).toBe(0);
  });
});

describe("the chain keys of a restore", () => {
  it("are checked against the public keys kept when it was planned, the server restarted before any reading", async () => {
    const folder = await mkdtemp(join(tmpdir(), "pitrus-restore-"));
    try {
      const file = join(folder, "pitrus.sqlite");
      await stopServer();
      await startServerWithPorts(ports, file);
      ada = await firstAdmin();
      await protectedWithAChain();
      const id = await plannedRestore();
      // Started again: the monitoring has not read the repository yet, and does not until its first round.
      await stopServer();
      await startServerWithPorts(ports, file);
      expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
      await handOverChainKeys(id);
      expect(await run(id)).toMatchObject({ state: "finished" });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("are refused with a key too many", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    const { sealed } = (await (await ada.browser.get(`/api/procedures/${id}/chain-keys`)).json()) as {
      sealed: Record<string, string>;
    };
    const c1 = await unsealChainKey(
      ageStreamEncryption,
      new Uint8Array(Buffer.from(sealed.c1 ?? "", "base64")),
      master.privateKey,
    );
    const extra = (await ageStreamEncryption.generateKeyPair()).privateKey.reveal();
    const response = await ada.browser.post(`/api/procedures/${id}/chain-keys`, {
      keys: { c1: c1.reveal(), c2: extra },
    });
    expect(await code(response)).toBe("wrong_chain_key");
  });

  it("are forgotten once the restore is cleaned up", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    await handOverChainKeys(id);
    platform.beforePart = (kind) => {
      if (kind === "run-job") throw new FakeInterruption();
    };
    expect((await run(id)).state).toBe("interrupted");
    platform.beforePart = undefined;
    expect((await view(id)).chainKeys).toEqual({ needed: true, held: true });
    // A clean-up stopped before it deleted the copy: it reads no chain, and takes no key while it goes on.
    platform.beforePart = (kind) => {
      if (kind === "delete-database") throw new FakeInterruption();
    };
    expect(await cleanUp(id)).toMatchObject({ state: "interrupted", detail: { phase: "clean-up" } });
    platform.beforePart = undefined;
    expect((await view(id)).chainKeys?.held ?? false).toBe(false);
    const during = await ada.browser.post(`/api/procedures/${id}/chain-keys`, { keys: await openedChainKeys(id) });
    expect(await code(during)).toBe("procedure_cleaning_up");
    expect((await cleanUp(id)).state).toBe("cleaned-up");
    expect((await view(id)).chainKeys?.held ?? false).toBe(false);
  });
});

describe("the source of a restore", () => {
  it("is the one chosen when it was planned, even once the repository changed", async () => {
    await protectedWithAChain();
    const id = await plannedRestore(before(30));
    const selected = (
      tool().select().from(procedures).where(eq(procedures.id, id)).get()?.input as {
        selection: { segments: { object: { key: string } }[]; backups: { object: { key: string } }[] };
      }
    ).selection;
    // The chain's index is gone from the bucket: the window no longer offers the minute, but the restore reads what
    // its plan chose.
    for await (const key of storage.list(`${AGENT}/`)) {
      if (key.includes("index")) await storage.delete(key);
    }
    expect(await code(await planRestore(before(30)))).toBe("outside_window");
    await handOverChainKeys(id);
    expect(await run(id)).toMatchObject({ state: "finished" });
    // The very objects the plan chose, by their keys, no more and no fewer.
    const chosen = [...selected.backups, ...selected.segments].map((item) => item.object.key);
    expect(chosen.length).toBeGreaterThan(0);
    expect([...fetched].sort()).toEqual([...new Set(chosen)].sort());
  });

  it("keeps the original's image and network from its plan", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    await handOverChainKeys(id);
    const [ref, original] = [...platform.databases].find(([, database]) => database.name === "orders") ?? [];
    if (ref === undefined || original === undefined) throw new Error("No original.");
    // Changed on the platform after the plan: another image, and off the network its jobs reach it by.
    platform.databases.set(ref, { ...original, image: "fake-database:2", onPlatformNetwork: false });
    expect(await run(id)).toMatchObject({ state: "finished" });
    expect(copyOf(id)?.image).not.toBe("fake-database:2");
  });
});

/** The original on the fake platform, started with these settings and this environment. */
function originalStartsWith(settings: readonly string[], environment: Record<string, string>): void {
  const original = [...platform.databases.values()].find((database) => database.name === "orders");
  if (original === undefined) throw new Error("No original.");
  original.startup = {
    channel: "arguments",
    arguments: [...settings],
    environment: Object.entries(environment).map(([name, value]) => ({ name, value: Secret.of(value) })),
  };
}

describe("the start-up of a restored database", () => {
  it("is the original's as the plan read it, its environment's values read at the run", async () => {
    await protectedWithAChain();
    originalStartsWith(["--work_mem=4MB"], { TZ: "UTC" });
    const id = await plannedRestore();
    await handOverChainKeys(id);
    // Changed on the platform after the plan: the copy is still created as the plan read it.
    originalStartsWith(["--work_mem=64MB"], { TZ: "Europe/Paris" });
    expect(await run(id)).toMatchObject({ state: "finished" });
    const startup = copyOf(id)?.startup;
    expect(startup?.channel === "arguments" ? startup.arguments : []).toEqual(["--work_mem=4MB"]);
    // A value is a secret the tool data never holds: it is read at the run.
    expect(startup?.environment?.map((variable) => [variable.name, variable.value.reveal()])).toEqual([
      ["TZ", "Europe/Paris"],
    ]);
  });

  it("is refused once a variable of the original is gone, before the copy is created, and cleaned up", async () => {
    await protectedWithAChain();
    originalStartsWith(["--work_mem=4MB"], { TZ: "UTC" });
    const id = await plannedRestore();
    await handOverChainKeys(id);
    originalStartsWith(["--work_mem=4MB"], {});
    expect(await code(await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false }))).toBe(
      "original_changed",
    );
    expect(copyOf(id)).toBeUndefined();
    expect((await cleanUp(id)).state).toBe("cleaned-up");
  });
});

describe("a blocked restore", () => {
  it("names the resource in cause, as the platform named it, beside its reason", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    await handOverChainKeys(id);
    // Someone made a database of the copy's name: the restore does not take it for its own.
    const name = restoredName(procedureId(id));
    platform.addDatabase({ name, mainPassword: Secret.of(MAIN_PASSWORD) });
    expect(await run(id)).toMatchObject({
      state: "blocked",
      detail: { step: "create", reason: "name-taken", resource: name },
      // The agent's server, which the registry names "server" here: the copy runs there too.
      subject: { database: "orders", server: "server" },
      restored: { databaseName: "orders", server: "server" },
      finishedAt: null,
    });
  });
});

describe("planning a restore or a discard", () => {
  it("refuses a minute with seconds, at the API and in the service alike", async () => {
    await protectedWithAChain();
    expect(minute.safeParse(new Date(before(30).getTime() + 1000).toISOString()).success).toBe(false);
    expect(minute.safeParse(before(30).toISOString()).success).toBe(true);
    const service = app.get(ProceduresService);
    await expect(
      service.planRestore({ account: { id: "a", name: "Ada" }, ipAddress: undefined }, "token", {
        databaseId: DATABASE,
        target: new Date(before(30).getTime() + 1000).toISOString(),
        image: null,
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("refuses a database being protected", async () => {
    await protectedWithAChain();
    tool().update(protectedDatabases).set({ state: "activating" }).where(eq(protectedDatabases.id, DATABASE)).run();
    expect(await code(await planRestore(before(30)))).toBe("database_not_found");
  });

  it("refuses an original the platform no longer has, its backups kept", async () => {
    await protectedWithAChain();
    const [ref] = [...platform.databases].find(([, database]) => database.name === "orders") ?? [];
    if (ref === undefined) throw new Error("No original.");
    platform.databases.delete(ref);
    expect(await code(await planRestore(before(30)))).toBe("original_not_on_platform");
  });

  it("refuses to discard a database still being restored, or to clean up a discard that started", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    const name = restoredName(procedureId(id));
    const busy = await ada.browser.post(`/api/restored/${id}/discard`, { confirmation: name }, await confirmed(ada));
    expect(await code(busy)).toBe("restored_busy");
    await handOverChainKeys(id);
    expect((await run(id)).state).toBe("finished");
    const discard = await ada.browser.post(`/api/restored/${id}/discard`, { confirmation: name }, await confirmed(ada));
    const { procedureId: discardId } = (await discard.json()) as { procedureId: string };
    platform.beforePart = (kind) => {
      if (kind === "delete-database") throw new FakeInterruption();
    };
    expect((await run(discardId)).state).toBe("interrupted");
    platform.beforePart = undefined;
    expect(await code(await ada.browser.post(`/api/procedures/${discardId}/clean-up`, {}))).toBe("discard_started");
  });

  it("has the shell check the name the person typed, not the one it expects", async () => {
    await protectedWithAChain();
    const id = await plannedRestore();
    await handOverChainKeys(id);
    expect((await run(id)).state).toBe("finished");
    const name = restoredName(procedureId(id));
    const discard = await ada.browser.post(`/api/restored/${id}/discard`, { confirmation: name }, await confirmed(ada));
    const { procedureId: discardId } = (await discard.json()) as { procedureId: string };
    // The name kept with the discard is not the copy's: the shell does not delete it.
    tool()
      .update(procedures)
      .set({ input: { restored: id, confirmation: "orders" } })
      .where(eq(procedures.id, discardId))
      .run();
    expect(await run(discardId)).toMatchObject({ state: "unconfirmed" });
    expect(copyOf(id)).toBeDefined();
  });

  it("names the procedure that holds the agent back, never a restore", async () => {
    await protectedWithAChain();
    await plannedRestore();
    const at = clock.now().toISOString();
    tool()
      .insert(procedures)
      .values({
        id: "iunfinished",
        kind: "install-agent",
        agentId: AGENT,
        databaseId: null,
        input: {},
        state: "interrupted",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const refused = await ada.browser.post(
      `/api/protections/${DATABASE}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    expect(await refused.json()).toMatchObject({ code: "agent_busy", procedureId: "iunfinished" });
  });
});

describe("the summary of a restore", () => {
  it("says it is partial when its logs are longer than the platform gives, and keeps what the task printed last", async () => {
    await protectedWithAChain();
    // A summary task that lists more tables than the platform gives lines of logs: its start is cut.
    const summary = engine.restoreSummary.bind(engine);
    engine.restoreSummary = (database) => ({
      ...summary(database),
      script: [
        `echo 'pitrus-summary-start${TAB}1'`,
        ...Array.from(
          { length: 12_000 },
          (_, index) => `echo 'pitrus-summary${TAB}shop${TAB}public${TAB}t${String(index)}${TAB}1'`,
        ),
        `echo 'pitrus-kept-off${TAB}archive_mode${TAB}off${TAB}no archiving'`,
        `echo 'pitrus-summary-end${TAB}1'`,
      ].join("\n"),
    });
    const id = await plannedRestore();
    await handOverChainKeys(id);
    expect(await run(id)).toMatchObject({ state: "finished" });
    const [copy] = await restored();
    expect(copy?.summary).toMatchObject({ partial: true, keptOff: [{ setting: "archive_mode", value: "off" }] });
    expect(copy?.summary?.tables).toHaveLength(1000);
    // The tables read past the thousand kept are counted too: nearly 9 000 of the 10 000 lines read, the platform's
    // own lines and the task's last ones aside.
    expect(copy?.summary?.moreTables).toBeGreaterThan(8_990);
    expect(copy?.summary?.moreTables).toBeLessThanOrEqual(9_000);
  });

  it("does not hold the restore back when its logs cannot be read", async () => {
    await protectedWithAChain();
    const open = platform.open.bind(platform);
    platform.open = (key) => ({
      ...open(key),
      readJobLogs: () => Promise.reject(new Error("The logs could not be read.")),
    });
    const id = await plannedRestore();
    await handOverChainKeys(id);
    expect(await run(id)).toMatchObject({ state: "finished" });
    expect((await restored())[0]).toMatchObject({ state: "restored", summary: null });
    expect(platform.jobs.size).toBe(0);
  });
});

describe("the steps a restore shows", () => {
  it("place the writing of its inputs first, and their removal once the jobs that read them are gone", () => {
    expect(stepsOf({ kind: "restore", input: { prepares: true } })).toEqual([
      "write-inputs",
      "create",
      "fill",
      "remove-inputs",
      "start",
      "open",
    ]);
    expect(stepsOf({ kind: "restore", input: { prepares: false } })).toEqual([
      "write-inputs",
      "create",
      "start",
      "open",
      "remove-inputs",
    ]);
  });
});
