// The keys and the settings of a bucket against SeaweedFS in Docker (docs/adr/0035): a key that only writes deletes
// nothing, an agent's key stays in its folder, the check of a key finds what it may do, and the adapter reads back the
// versioning, the object lock and the lifecycle rules a person set.

import { AccessDeniedError, lifecycleGuide, reviewLifecycleRules, Secret } from "@pitrus/core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import {
  accessPolicy,
  type AccessPolicyInput,
  lifecycleConfiguration,
  S3ObjectStorage,
  S3StorageError,
} from "../src/index.js";
import { lifecycleXml } from "../src/fake-s3.test-support.js";
import { RUN_LABEL, TEST_LABEL } from "./global-setup.js";
import {
  adminRequest,
  createBucket,
  createLimitedKey,
  type SeaweedFs,
  startSeaweedFs,
  type TestKey,
} from "./seaweedfs.js";

const DAY = 86_400_000;
const PREFIX = "pitrus/";
let seaweed: SeaweedFs | undefined;

beforeAll(async () => {
  seaweed = await startSeaweedFs({ [TEST_LABEL]: "storage-s3", [RUN_LABEL]: inject("pitrusTestRun") });
});

afterAll(async () => {
  await seaweed?.container.stop({ remove: true, removeVolumes: true });
});

function server(): SeaweedFs {
  if (seaweed === undefined) throw new Error("SeaweedFS did not start.");
  return seaweed;
}

function storage(bucket: string, key: TestKey, prefix = PREFIX): S3ObjectStorage {
  return new S3ObjectStorage({
    endpoint: server().endpoint,
    region: server().region,
    bucket,
    prefix,
    accessKey: key.accessKey,
    secretKey: key.secretKey,
    retries: 0,
  });
}

let users = 0;
async function keyFor(bucket: string, input: Omit<AccessPolicyInput, "bucket" | "prefix">): Promise<TestKey> {
  users += 1;
  return createLimitedKey(server(), `user-${String(users)}`, accessPolicy({ bucket, prefix: PREFIX, ...input }));
}

/** The status of the refusal of a request; a deletion refused is the port's own error, AccessDeniedError, for a 403. */
async function refused(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AccessDeniedError) return 403;
    if (error instanceof S3StorageError) return error.status;
    throw error;
  }
  return undefined;
}

async function collect(keys: AsyncIterable<string>): Promise<string[]> {
  const all: string[] = [];
  for await (const key of keys) all.push(key);
  return all;
}

function admin(bucket: string): S3ObjectStorage {
  return storage(bucket, server().admin, "");
}

describe("a key that only writes", () => {
  it("writes, reads and lists, but deletes nothing, and its check says so", async () => {
    const bucket = await createBucket(server());
    const key = await keyFor(bucket, { holder: { kind: "interface" }, deletes: false, tags: false });
    const writer = storage(bucket, key);
    await writer.put("agent-1/state", new Uint8Array([1, 2, 3]));
    expect((await writer.stat("agent-1/state"))?.size).toBe(3);
    expect(await collect(writer.list(""))).toEqual(["agent-1/state"]);

    expect(await refused(writer.delete("agent-1/state"))).toBe(403);
    expect((await admin(bucket).stat(`${PREFIX}agent-1/state`))?.size).toBe(3);
    expect(await writer.checkDeletion()).toEqual({ deletes: false, erases: false });
  });

  it("of an agent stays in its folder, and may tag what it writes", async () => {
    const bucket = await createBucket(server());
    const key = await keyFor(bucket, { holder: { kind: "agent", agent: "agent-1" }, deletes: false, tags: true });
    const agent = storage(bucket, key);
    await agent.put("agent-1/orders/chains/c1/backup-0", new Uint8Array([1]), { tags: { "pitrus-place": "backup" } });
    expect(await refused(agent.put("agent-2/state", new Uint8Array([1])))).toBe(403);
    expect(await refused(agent.put("interface/x", new Uint8Array([1])))).toBe(403);
    expect(await refused(agent.delete("agent-1/orders/chains/c1/backup-0"))).toBe(403);
    expect(await collect(admin(bucket).list(PREFIX))).toEqual([`${PREFIX}agent-1/orders/chains/c1/backup-0`]);
  });
});

describe("a key that may delete", () => {
  it("erases in a bucket that keeps no versions", async () => {
    const bucket = await createBucket(server());
    const key = await keyFor(bucket, { holder: { kind: "interface" }, deletes: true, tags: false });
    const deleting = storage(bucket, key);
    await deleting.put("agent-1/state", new Uint8Array([1]));
    await deleting.delete("agent-1/state");
    expect(await deleting.stat("agent-1/state")).toBeUndefined();
    expect(await deleting.inspect(new Date(0))).toMatchObject({ deletes: true, erases: true, versioning: "off" });
  });

  it("only hides what it deletes in a bucket that keeps versions, when it may not delete versions", async () => {
    const bucket = await createBucket(server(), { versioned: true });
    const policy = JSON.parse(
      accessPolicy({ bucket, prefix: PREFIX, holder: { kind: "interface" }, deletes: true, tags: false }),
    ) as { Statement: { Sid: string; Effect: string; Action: string[]; Resource: string[] }[] };
    policy.Statement.push({
      Sid: "KeepVersions",
      Effect: "Deny",
      Action: ["s3:DeleteObjectVersion"],
      Resource: [`arn:aws:s3:::${bucket}/*`],
    });
    users += 1;
    const key = await createLimitedKey(server(), `user-${String(users)}`, JSON.stringify(policy));
    const deleting = storage(bucket, key);
    await deleting.put("agent-1/state", new Uint8Array([1]));
    await deleting.delete("agent-1/state");
    expect(await deleting.stat("agent-1/state")).toBeUndefined();
    const versions = await adminRequest(server(), { method: "GET", bucket, query: [["versions", ""]] });
    expect(versions.body).toContain(`<Key>${PREFIX}agent-1/state</Key>`);
    expect(await deleting.inspect(new Date(0))).toMatchObject({ deletes: true, erases: false, versioning: "enabled" });
  });
});

describe("the settings a person sets on the bucket", () => {
  it("are read back by the interface's key: the lifecycle rules of the guide, which the review accepts", async () => {
    const bucket = await createBucket(server(), { versioned: true });
    const guide = { prefix: PREFIX, keep: 30 * DAY, fullEvery: 7 * DAY };
    const rules = lifecycleGuide(guide);
    // What a person sends with the JSON Pitrus shows, in the XML of the API.
    const xml = lifecycleXml(lifecycleConfiguration(rules));
    const set = await adminRequest(server(), { method: "PUT", bucket, query: [["lifecycle", ""]], body: xml });
    expect(set.status).toBe(200);

    const key = await keyFor(bucket, { holder: { kind: "interface" }, deletes: false, tags: false });
    const inspection = await storage(bucket, key).inspect(new Date(0));
    expect(inspection).toMatchObject({ deletes: false, versioning: "enabled", objectLockDays: null });
    expect(inspection.lifecycle).toEqual(rules);
    expect(
      reviewLifecycleRules({ ...guide, bucketRules: inspection.lifecycle ?? [], versioned: true }).problems,
    ).toEqual([]);
  });

  it("are read back with the object lock's default retention", async () => {
    const bucket = await createBucket(server(), { locked: true });
    const set = await adminRequest(server(), {
      method: "PUT",
      bucket,
      query: [["object-lock", ""]],
      body: "<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>2</Days></DefaultRetention></Rule></ObjectLockConfiguration>",
    });
    expect(set.status).toBe(200);
    const key = await keyFor(bucket, { holder: { kind: "interface" }, deletes: false, tags: false });
    expect(await storage(bucket, key).inspect(new Date(0))).toMatchObject({
      deletes: false,
      versioning: "enabled",
      objectLockDays: 2,
      lifecycle: [],
    });
  });

  it("are left unread, never guessed, when the key may not read them", async () => {
    const bucket = await createBucket(server());
    users += 1;
    const policy = JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        { Effect: "Allow", Action: ["s3:ListBucket"], Resource: [`arn:aws:s3:::${bucket}`] },
        { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject"], Resource: [`arn:aws:s3:::${bucket}/*`] },
      ],
    });
    const key = await createLimitedKey(server(), `user-${String(users)}`, policy);
    const inspection = await storage(bucket, key).inspect(new Date(0));
    expect(inspection.deletes).toBe(false);
    expect(inspection.versioning).toBeUndefined();
    expect(inspection.lifecycle).toBeUndefined();
  });
});

describe("the secrets of a key", () => {
  it("never appear in an error", async () => {
    const bucket = await createBucket(server());
    const key = await keyFor(bucket, { holder: { kind: "interface" }, deletes: false, tags: false });
    const error = await storage(bucket, key)
      .delete("agent-1/state")
      .then(
        () => undefined,
        (failure: unknown) => failure,
      );
    expect(String(error)).not.toContain(key.secretKey.reveal());
    expect(String(error)).not.toContain(key.accessKey.reveal());
    expect(Secret.of("x")).toBeDefined();
  });
});
