// An S3-compatible server whose keys can be limited, for the integration tests of the keys and the retention
// (docs/adr/0035): SeaweedFS (https://github.com/seaweedfs/seaweedfs), a single process in Docker, with IAM users and
// access policies in the language of AWS, bucket versioning, object lock, and lifecycle rules. Garage, which the other
// integration tests use (docs/adr/0018), has neither versioning nor rights by folder. SeaweedFS is maintained, under
// the Apache-2.0 licence. Pinned by the digest of its multi-architecture index.

import { createHash, randomBytes } from "node:crypto";

import { Secret } from "@pitrus/core";
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";

import { amzDate, authorization, sha256Hex } from "../src/signature.js";

export const SEAWEEDFS_IMAGE =
  "chrislusf/seaweedfs:4.58@sha256:f26673b1a6c7545d8b68f70513ebe07b71d2c5d1173357039e5b679bcb5ea168";

const REGION = "us-east-1";
const API_PORT = 8333;

/** A key of access made for the run. */
export interface TestKey {
  readonly accessKey: Secret;
  readonly secretKey: Secret;
}

/** A running SeaweedFS. */
export interface SeaweedFs {
  readonly container: StartedTestContainer;
  readonly endpoint: string;
  readonly region: string;
  /** The key of the administrator, which sets the buckets up as a person would at the provider. */
  readonly admin: TestKey;
}

/** Runs commands of `weed shell`, one per line, and gives what it printed. */
export async function weedShell(container: StartedTestContainer, commands: readonly string[]): Promise<string> {
  const result = await container.exec(["sh", "-c", `printf '%s\\n' "$0" | weed shell`, commands.join("\n")]);
  if (result.exitCode !== 0) throw new Error(`weed shell failed:\n${result.output}`);
  if (/^error:|\berror\b.*:/imu.test(result.output) && !/no error/iu.test(result.output)) {
    throw new Error(`weed shell refused:\n${result.output}`);
  }
  return result.output;
}

function newKey(): { accessKey: string; secretKey: string } {
  return { accessKey: `PT${randomBytes(9).toString("hex").toUpperCase()}`, secretKey: randomBytes(24).toString("hex") };
}

/** Starts SeaweedFS with an administrator, whose key the setup uses. */
export async function startSeaweedFs(labels: Record<string, string>): Promise<SeaweedFs> {
  const container = await new GenericContainer(SEAWEEDFS_IMAGE)
    .withLabels(labels)
    .withCommand(["server", "-dir=/data", "-s3", "-master.volumeSizeLimitMB=16", "-volume.max=300"])
    .withExposedPorts(API_PORT)
    .withWaitStrategy(Wait.forLogMessage(/received ring update/u))
    .start();
  try {
    const admin = newKey();
    await waitForShell(container);
    await weedShell(container, [
      `s3.configure -user pitrus-admin -access_key ${admin.accessKey} -secret_key ${admin.secretKey} -actions Admin,Read,Write,List,Tagging -apply`,
    ]);
    return {
      container,
      endpoint: `http://${container.getHost()}:${String(container.getMappedPort(API_PORT))}`,
      region: REGION,
      admin: { accessKey: Secret.of(admin.accessKey), secretKey: Secret.of(admin.secretKey) },
    };
  } catch (error) {
    await container.stop({ remove: true, removeVolumes: true });
    throw error;
  }
}

async function waitForShell(container: StartedTestContainer): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await container.exec(["sh", "-c", "echo 's3.bucket.list' | weed shell"]);
    if (result.exitCode === 0 && !/error/iu.test(result.output)) return;
    if (attempt > 30) throw new Error(`weed shell never answered:\n${result.output}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** Creates a bucket, keeping versions or not, with object lock or not, as a person would at the provider. */
export async function createBucket(
  seaweed: SeaweedFs,
  options: { readonly versioned?: boolean; readonly locked?: boolean } = {},
): Promise<string> {
  const bucket = `pitrus-test-${randomBytes(4).toString("hex")}`;
  await weedShell(seaweed.container, [
    `s3.bucket.create -name ${bucket} -owner pitrus-admin${options.locked === true ? " -withLock" : ""}`,
    ...(options.versioned === true && options.locked !== true ? [`s3.bucket.versioning -name ${bucket} -enable`] : []),
  ]);
  return bucket;
}

/** Creates a user whose key the policy limits, as a person would at the provider, and gives the key. */
export async function createLimitedKey(seaweed: SeaweedFs, name: string, policy: string): Promise<TestKey> {
  const key = newKey();
  const file = `/tmp/${name}.json`;
  await seaweed.container.copyContentToContainer([{ content: policy, target: file }]);
  await weedShell(seaweed.container, [
    `s3.user.create -name ${name} -access_key ${key.accessKey} -secret_key ${key.secretKey}`,
    `s3.policy -put -name ${name} -file ${file}`,
    `s3.policy.attach -policy ${name} -user ${name}`,
  ]);
  return { accessKey: Secret.of(key.accessKey), secretKey: Secret.of(key.secretKey) };
}

/**
 * Sends one signed request with the administrator's key, for what the tests set up as a person would and the adapter
 * never sends: a setting of the bucket. Gives the status and the body.
 */
export async function adminRequest(
  seaweed: SeaweedFs,
  request: { method: string; bucket: string; query: [string, string][]; body?: string },
): Promise<{ status: number; body: string }> {
  const endpoint = new URL(seaweed.endpoint);
  const body = new TextEncoder().encode(request.body ?? "");
  const payloadHash = sha256Hex(body);
  const now = new Date();
  const path = `/${request.bucket}`;
  const headers: Record<string, string> = {
    host: endpoint.host,
    "x-amz-date": amzDate(now),
    "x-amz-content-sha256": payloadHash,
    ...(request.body === undefined ? {} : { "content-md5": createHash("md5").update(body).digest("base64") }),
  };
  const signed = authorization(
    { method: request.method, path, query: request.query, headers, payloadHash },
    { accessKey: seaweed.admin.accessKey, secretKey: seaweed.admin.secretKey },
    seaweed.region,
    now,
  );
  const search = request.query.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  const { host: _host, ...sent } = headers;
  const response = await fetch(`${seaweed.endpoint}${path}?${search.join("&")}`, {
    method: request.method,
    headers: { ...sent, authorization: signed },
    ...(request.body === undefined ? {} : { body }),
  });
  return { status: response.status, body: await response.text() };
}
