// The test bucket, from the `.env` file of the main checkout (`WALBACK_S3_*`), never printed; and the folder of a run
// in it, `pitrus-v1/<step>/`, or `pitrus-v1/<step>/<lane>/` for a lane (src/step.ts), the only one a run writes,
// which its tools empty.

import type { ObjectStorage } from "@pitrus/core";
import { S3ObjectStorage } from "@pitrus/storage-s3";

import type { TestAccess, TestBucket } from "./access.js";
import { laneOf, stepOf } from "./step.js";

export function testBucket(access: TestAccess): TestBucket {
  if (access.bucket === undefined) {
    throw new Error("No test bucket: the .env file of the main checkout has no WALBACK_S3_* settings.");
  }
  return access.bucket;
}

/** The folder of a run in the test bucket, by its word: `pitrus-v1/s27/`, or `pitrus-v1/s27/a/` for a lane. */
export function stepBucketPrefix(word: string): string {
  const lane = laneOf(word);
  return `pitrus-v1/${stepOf(word)}/${lane === undefined ? "" : `${lane}/`}`;
}

/** The test bucket, seen from a folder. */
export function bucketStorage(bucket: TestBucket, prefix: string): S3ObjectStorage {
  return new S3ObjectStorage({
    endpoint: bucket.endpoint,
    region: bucket.region,
    bucket: bucket.bucket,
    prefix,
    accessKey: bucket.accessKey,
    secretKey: bucket.secretKey,
    pathStyle: true,
  });
}

/**
 * Deletes every object a storage lists, then lists again: fails if any is left, naming how many, never a key. Returns
 * how many it deleted. In a versioned bucket, a deletion leaves a marker over the versions, which the bucket's rules
 * expire.
 */
export async function emptyStorage(storage: ObjectStorage, what: string): Promise<number> {
  let deleted = 0;
  for await (const key of storage.list("")) {
    await storage.delete(key);
    deleted++;
  }
  let left = 0;
  for await (const key of storage.list("")) {
    if (key.length > 0) left++;
  }
  if (left > 0) throw new Error(`${String(left)} object(s) are left in ${what} after it was emptied.`);
  return deleted;
}
