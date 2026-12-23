// Around a run of the agent's integration tests: gives the run its identifier, starts one Garage that every suite
// shares, each under its own prefix, then removes the containers and networks the run started, found by their labels.
// Before the run, it removes those that a crashed run left more than three hours ago; it never touches another run in
// progress, nor anything else of Docker.

import { randomBytes, randomUUID } from "node:crypto";

import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from "testcontainers";
import type { TestProject } from "vitest/node";

import { GARAGE_IMAGE } from "./images.js";

export const TEST_LABEL = "pitrus.test";
export const RUN_LABEL = "pitrus.test.run";
const STALE_MS = 3 * 60 * 60 * 1000;
const API_PORT = 3900;

/** The bucket the suites share: where it answers, its name and the key of access of the run. */
export interface TestBucket {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    /** The identifier of a run of the integration tests. */
    pitrusTestRun: string;
    pitrusTestBucket: TestBucket;
  }
}

async function sweep(run?: string): Promise<void> {
  const { dockerode } = (await getContainerRuntimeClient()).container;
  const label = run === undefined ? `${TEST_LABEL}=agent` : `${RUN_LABEL}=${run}`;
  const old = (created: number): boolean => run !== undefined || Date.now() - created > STALE_MS;
  const containers = await dockerode.listContainers({ all: true, filters: { label: [label] } });
  for (const info of containers.filter((candidate) => old(candidate.Created * 1000))) {
    await dockerode
      .getContainer(info.Id)
      .remove({ force: true, v: true })
      .catch(() => undefined);
  }
  const networks = await dockerode.listNetworks({ filters: { label: [label] } });
  for (const network of networks.filter((candidate) => old(Date.parse(candidate.Created)))) {
    await dockerode
      .getNetwork(network.Id)
      .remove()
      .catch(() => undefined);
  }
  // The data volume a minor upgrade keeps, once its run's containers are gone: at the end of the run, and before a run
  // when an earlier one stopped before its end, as old as a container left behind. Another run's may be free for a
  // moment, between the two servers of its upgrade, but is never that old.
  const { Volumes: volumes } = await dockerode.listVolumes({ filters: { label: [label] } });
  // The Engine API gives each volume its creation time, which the types of dockerode leave out.
  const createdAt = (volume: object): number => Date.parse(String((volume as { CreatedAt?: string }).CreatedAt));
  for (const volume of volumes.filter((candidate) => old(createdAt(candidate)))) {
    await dockerode
      .getVolume(volume.Name)
      .remove()
      .catch(() => undefined);
  }
}

async function garage(container: StartedTestContainer, args: readonly string[]): Promise<string> {
  const result = await container.exec(["/garage", ...args]);
  if (result.exitCode !== 0) throw new Error(`garage ${args[0] ?? ""} failed:\n${result.output}`);
  return result.output;
}

/** Starts Garage with one node, one bucket and one key of access that may use it. */
async function startGarage(labels: Record<string, string>): Promise<{
  container: StartedTestContainer;
  bucket: TestBucket;
}> {
  const region = "garage";
  const config = [
    'metadata_dir = "/var/lib/garage/meta"',
    'data_dir = "/var/lib/garage/data"',
    'db_engine = "sqlite"',
    "replication_factor = 1",
    'rpc_bind_addr = "[::]:3901"',
    'rpc_public_addr = "127.0.0.1:3901"',
    `rpc_secret = "${randomBytes(32).toString("hex")}"`,
    "[s3_api]",
    `s3_region = "${region}"`,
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
    bucket: {
      endpoint: `http://${container.getHost()}:${String(container.getMappedPort(API_PORT))}`,
      region,
      bucket,
      accessKey,
      secretKey,
    },
  };
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const run = randomUUID();
  project.provide("pitrusTestRun", run);
  await sweep();
  const { container, bucket } = await startGarage({ [TEST_LABEL]: "agent", [RUN_LABEL]: run });
  project.provide("pitrusTestBucket", bucket);
  return async () => {
    await container.stop({ remove: true, removeVolumes: true }).catch(() => undefined);
    await sweep(run);
  };
}
