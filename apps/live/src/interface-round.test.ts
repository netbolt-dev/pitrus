// The trial's rounds of the interface keep, from one to the next, what the server keeps: the first trial on the test
// Dokploy that measured silence by the interface's clock never saw the agent silent, since each round started over.
import {
  agentId,
  agentKey,
  ageStreamEncryption,
  certifyAgent,
  type DatabaseDetails,
  databaseId,
  type DatabaseRef,
  deriveCertificationKey,
  type PlatformSession,
  Secret,
  type ServerRef,
  SigningKey,
  stateKey,
  writeAgentState,
} from "@pitrus/core";
import { FakeEngine, MemoryObjectStorage } from "@pitrus/core/testing";
import { PostgresEngine } from "@pitrus/engine-postgres";
import { describe, expect, it } from "vitest";

import { InterfaceRound } from "./interface-round.js";

const AGENT = agentId("s20-agent");
const START = new Date("2026-12-20T08:00:00Z");
const minute = (minutes: number): Date => new Date(START.getTime() + minutes * 60_000);

describe("the trial's rounds of the interface", () => {
  it("find an agent silent once its state stays unchanged for fifteen minutes, round after round", async () => {
    const storage = new MemoryObjectStorage();
    const master = await ageStreamEncryption.generateKeyPair();
    const certification = deriveCertificationKey(master.privateKey);
    const signingKey = SigningKey.generate();
    await storage.put(
      agentKey(AGENT),
      certifyAgent({ agent: AGENT, signingKey: signingKey.verifyingKey, issued: minute(-60) }, certification),
    );
    // The agent's last state, before the storage was cut off: nothing more comes.
    await storage.put(
      stateKey(AGENT, 7),
      writeAgentState({ agent: AGENT, sequence: 7, written: minute(0), databases: [] }, signingKey),
    );
    const rounds = new InterfaceRound(storage, certification.verifyingKey, new FakeEngine());
    const delivered: string[] = [];

    const kinds: string[][] = [];
    for (let at = 1; at <= 17; at++) {
      const result = await rounds.round(minute(at), undefined, (due) => {
        delivered.push(...due.map((alert) => alert.kind));
        return Promise.resolve();
      });
      kinds.push(result.failing.map((alert) => alert.kind));
    }

    // First seen at minute 1: silent past minute 16, once.
    expect(kinds.slice(0, 15).flat()).toEqual([]);
    expect(kinds.at(-1)).toEqual(["agent-silent"]);
    expect(delivered).toEqual(["agent-silent"]);
  });

  it("find an agent silent after the delay the trial gives", async () => {
    const storage = new MemoryObjectStorage();
    const master = await ageStreamEncryption.generateKeyPair();
    const certification = deriveCertificationKey(master.privateKey);
    const signingKey = SigningKey.generate();
    await storage.put(
      agentKey(AGENT),
      certifyAgent({ agent: AGENT, signingKey: signingKey.verifyingKey, issued: minute(-60) }, certification),
    );
    await storage.put(
      stateKey(AGENT, 7),
      writeAgentState({ agent: AGENT, sequence: 7, written: minute(0), databases: [] }, signingKey),
    );
    const rounds = new InterfaceRound(storage, certification.verifyingKey, new FakeEngine(), {
      silentAfter: 2 * 60_000,
    });
    const kinds: string[][] = [];
    for (let at = 1; at <= 4; at++) kinds.push((await rounds.round(minute(at))).failing.map((alert) => alert.kind));
    expect(kinds).toEqual([[], [], [], ["agent-silent"]]);
  });

  it("find a restore refused once the platform starts a database with its own configuration file", async () => {
    const storage = new MemoryObjectStorage();
    const master = await ageStreamEncryption.generateKeyPair();
    const certification = deriveCertificationKey(master.privateKey);
    const signingKey = SigningKey.generate();
    const database = databaseId("s20-db-16");
    await storage.put(
      agentKey(AGENT),
      certifyAgent({ agent: AGENT, signingKey: signingKey.verifyingKey, issued: minute(-60) }, certification),
    );
    // The agent reports the database as protected: a round keeps the checks of such databases only.
    await storage.put(
      stateKey(AGENT, 7),
      writeAgentState(
        { agent: AGENT, sequence: 7, written: minute(0), databases: [{ database, chains: [] }] },
        signingKey,
      ),
    );
    let args: string[] = [];
    const details = (): DatabaseDetails => ({
      ref: "postgres-16" as DatabaseRef,
      name: "s20-db-16",
      engine: "postgresql",
      image: "postgres:16",
      server: "local" as ServerRef,
      place: ["pitrus-v1", "production"],
      host: "s20-db-16",
      port: 5432,
      mainUser: "postgres",
      mainPassword: Secret.of("main password"),
      startup: { channel: "arguments", arguments: args },
      files: [],
      dataVolumes: ["s20-db-16-data"],
      dataPath: "/var/lib/postgresql/data",
      status: "running",
      onPlatformNetwork: true,
    });
    const session = { readDatabase: () => Promise.resolve(details()) } as unknown as PlatformSession;
    const platform = { session, databases: [{ agent: AGENT, database, ref: "postgres-16" as DatabaseRef }] };
    const rounds = new InterfaceRound(storage, certification.verifyingKey, new PostgresEngine());

    const before = await rounds.round(minute(1), platform);
    args = ["-c", "config_file=/etc/postgresql/s20.conf"];
    const after = await rounds.round(minute(2), platform);

    expect(before.failing).toEqual([]);
    expect(after.due.map((alert) => [alert.kind, alert.database])).toEqual([["restore-refused", database]]);
  });
});
