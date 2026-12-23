// The keys of the retention against a real bucket, run on demand (docs/adr/0035): with
// PITRUS_TEST_S3_ENV, the file of variables of bucket.integration.test.ts, which must also hold, for a bucket of its
// own at the same provider, with versioning on (and object lock, where the provider has it):
//
// - PITRUS_V10_S3_BUCKET: that bucket, reached at WALBACK_S3_ENDPOINT, in WALBACK_S3_REGION (and WALBACK_S3_PATH_STYLE,
//   true by default);
// - PITRUS_V10_S3_WRITE_ACCESS_KEY, PITRUS_V10_S3_WRITE_SECRET_KEY: a key that may list, read and write, and tag,
//   under `pitrus-v1/s19/`, read the bucket's versioning, object lock and lifecycle rules, and never delete;
// - PITRUS_V10_S3_DELETE_ACCESS_KEY, PITRUS_V10_S3_DELETE_SECRET_KEY: a key that may also delete objects there;
// - optionally PITRUS_V10_KEEP_DAYS: the kept duration the lifecycle rules were set for, 30 by default.
//
// Skipped without them. Nothing is written outside `pitrus-v1/s19/`, no setting of the bucket is changed (the person
// sets the lifecycle rules by following the guide of Pitrus), and what was written is deleted at the end with the key
// that may delete. No value of the variables is printed; what the check of each key found is.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { DEFAULT_BACKUP_SCHEDULE, reviewLifecycleRules, Secret } from "@pitrus/core";
import { afterAll, describe, expect, it } from "vitest";

import { S3ObjectStorage, S3StorageError, type S3StorageOptions } from "../src/index.js";

/** The folder of this step, which the keys are limited to: the installation's prefix, as the guide reads it. */
const FOLDER = "pitrus-v1/s19/";
const DAY = 86_400_000;
const file = process.env.PITRUS_TEST_S3_ENV;
const run = randomUUID().slice(0, 8);

function readVariables(path: string): Map<string, string> {
  const variables = new Map<string, string>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      variables.set(match[1], match[2].replace(/^(['"])(.*)\1$/u, "$2"));
    }
  }
  return variables;
}

const variables = file === undefined ? new Map<string, string>() : readVariables(file);
const ready = ["PITRUS_V10_S3_BUCKET", "PITRUS_V10_S3_WRITE_ACCESS_KEY", "PITRUS_V10_S3_DELETE_ACCESS_KEY"].every(
  (name) => variables.has(name),
);

function required(name: string): string {
  const value = variables.get(name);
  if (value === undefined || value === "") throw new Error(`The file of variables lacks ${name}.`);
  return value;
}

function storage(keys: "WRITE" | "DELETE", prefix = FOLDER): S3ObjectStorage {
  const options: S3StorageOptions = {
    endpoint: required("WALBACK_S3_ENDPOINT"),
    region: required("WALBACK_S3_REGION"),
    bucket: required("PITRUS_V10_S3_BUCKET"),
    accessKey: Secret.of(required(`PITRUS_V10_S3_${keys}_ACCESS_KEY`)),
    secretKey: Secret.of(required(`PITRUS_V10_S3_${keys}_SECRET_KEY`)),
    pathStyle: variables.get("WALBACK_S3_PATH_STYLE") !== "false",
    prefix,
    retries: 2,
  };
  return new S3ObjectStorage(options);
}

async function status(promise: Promise<unknown>): Promise<number | "ok"> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof S3StorageError && error.status !== undefined) return error.status;
    throw error;
  }
}

const written = new Set<string>();

describe.skipIf(!ready)("the keys of the retention on the bucket of V10", () => {
  afterAll(async () => {
    const cleaner = storage("DELETE", "");
    for (const key of written) await cleaner.delete(key);
    for await (const key of cleaner.list(`${FOLDER}${run}/`)) throw new Error(`Left behind: ${key}`);
  });

  it("lets the key that only writes write, tag and read, but never delete", async () => {
    const writer = storage("WRITE");
    const key = `${run}/agent-1/state`;
    await writer.put(key, new Uint8Array([1, 2, 3]), { tags: { "pitrus-place": "state" } });
    written.add(`${FOLDER}${key}`);
    expect((await writer.stat(key))?.size).toBe(3);
    expect(await status(writer.delete(key))).toBe(403);
    expect((await storage("DELETE").stat(key))?.size).toBe(3);
    const inspection = await writer.inspect(new Date());
    console.info("The key that only writes:", JSON.stringify({ ...inspection, checkedAt: undefined }));
    expect(inspection.deletes).toBe(false);
  });

  it("reads with the key that only writes the bucket's settings the interface shows", async () => {
    const inspection = await storage("WRITE").inspect(new Date());
    // Undefined: a setting the key may not read, a right its policy lacks.
    expect(inspection.versioning, "the versioning, or the right to read it").toBe("enabled");
    expect(inspection.objectLockDays, "the right to read the object lock").not.toBeUndefined();
    expect(inspection.lifecycle, "the right to read the lifecycle rules").not.toBeUndefined();
  });

  it("finds in the lifecycle rules set by following the guide none that breaks the installation", async () => {
    const lifecycle = (await storage("WRITE").inspect(new Date())).lifecycle ?? [];
    const review = reviewLifecycleRules({
      prefix: FOLDER,
      keep: Number(variables.get("PITRUS_V10_KEEP_DAYS") ?? "30") * DAY,
      fullEvery: DEFAULT_BACKUP_SCHEDULE.fullEvery,
      bucketRules: lifecycle,
      versioned: true,
    });
    console.info("Rules read:", lifecycle.length, "- what the review finds:", JSON.stringify(review.problems));
    // The guide never sets a rule that takes whole chains or the agents' documents, nor one Pitrus cannot read.
    const broken = review.problems.filter((problem) =>
      ["takes-chains", "takes-documents", "unread"].includes(problem.kind),
    );
    expect(broken).toEqual([]);
  });

  it("finds that the key that may delete does, and what the bucket keeps of it", async () => {
    const deleting = storage("DELETE");
    const key = `${run}/agent-1/stale`;
    await deleting.put(key, new Uint8Array([1]));
    written.add(`${FOLDER}${key}`);
    await deleting.delete(key);
    expect(await deleting.stat(key)).toBeUndefined();
    const inspection = await deleting.inspect(new Date());
    console.info("The key that may delete:", JSON.stringify({ ...inspection, checkedAt: undefined }));
    expect(inspection.deletes).toBe(true);
  });
});
