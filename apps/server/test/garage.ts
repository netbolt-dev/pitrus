// An S3-compatible server for the integration tests of the server, started as packages/storage-s3/test/garage.ts
// starts it: Garage (https://garagehq.deuxfleurs.fr), a single node in Docker, with one bucket and one key of access
// made for the run. Garage is maintained, under the AGPL-3.0, which binds what is distributed, not an image a test
// runs. Pinned by the digest of its multi-architecture index, the same as the other packages'.

import { randomBytes } from "node:crypto";

import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";

export const GARAGE_IMAGE =
  "dxflrs/garage:v2.6.0@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013";

const REGION = "garage";
const API_PORT = 3900;

/** A running Garage, with the bucket and the key of access of the run. */
export interface Garage {
  readonly container: StartedTestContainer;
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
}

async function garage(container: StartedTestContainer, args: readonly string[]): Promise<string> {
  const result = await container.exec(["/garage", ...args]);
  if (result.exitCode !== 0) {
    throw new Error(`garage ${args[0] ?? ""} failed:\n${result.output}`);
  }
  return result.output;
}

/** Starts Garage, lays out its single node, and creates a bucket and a key of access that may use it. */
export async function startGarage(labels: Record<string, string>): Promise<Garage> {
  const config = [
    'metadata_dir = "/var/lib/garage/meta"',
    'data_dir = "/var/lib/garage/data"',
    'db_engine = "sqlite"',
    "replication_factor = 1",
    'rpc_bind_addr = "[::]:3901"',
    'rpc_public_addr = "127.0.0.1:3901"',
    `rpc_secret = "${randomBytes(32).toString("hex")}"`,
    "[s3_api]",
    `s3_region = "${REGION}"`,
    `api_bind_addr = "[::]:${String(API_PORT)}"`,
    "",
  ].join("\n");
  const container = await new GenericContainer(GARAGE_IMAGE)
    .withLabels(labels)
    .withCopyContentToContainer([{ content: config, target: "/etc/garage.toml", mode: 0o600 }])
    .withExposedPorts(API_PORT)
    // The image has no shell for the port check of Testcontainers: its log says when the API listens.
    .withWaitStrategy(Wait.forLogMessage(/S3 API server listening/u))
    .start();
  try {
    const node = (await garage(container, ["node", "id", "-q"])).trim().split("@")[0] ?? "";
    await garage(container, ["layout", "assign", "-z", "dc1", "-c", "1G", node]);
    await garage(container, ["layout", "apply", "--version", "1"]);
    const bucket = `pitrus-test-${randomBytes(4).toString("hex")}`;
    await garage(container, ["bucket", "create", bucket]);
    const accessKey = `GK${randomBytes(12).toString("hex")}`;
    const secretKey = randomBytes(32).toString("hex");
    await garage(container, ["key", "import", "--yes", accessKey, secretKey, "-n", "pitrus-test"]);
    await garage(container, ["bucket", "allow", "--read", "--write", "--owner", bucket, "--key", "pitrus-test"]);
    return {
      container,
      endpoint: `http://${container.getHost()}:${String(container.getMappedPort(API_PORT))}`,
      region: REGION,
      bucket,
      accessKey,
      secretKey,
    };
  } catch (error) {
    await container.stop({ remove: true, removeVolumes: true });
    throw error;
  }
}
