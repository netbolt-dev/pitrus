// Around a run of the integration tests: gives the run its identifier, then removes the containers it started, found
// by their labels. Before the run, it removes those that a crashed run left more than three hours ago; it never
// touches another run in progress, nor anything else of Docker.

import { randomUUID } from "node:crypto";

import { getContainerRuntimeClient } from "testcontainers";
import type { TestProject } from "vitest/node";

export const TEST_LABEL = "pitrus.test";
export const RUN_LABEL = "pitrus.test.run";
const STALE_MS = 3 * 60 * 60 * 1000;

declare module "vitest" {
  export interface ProvidedContext {
    /** The identifier of a run of the integration tests, given by the global setup. */
    pitrusTestRun: string;
  }
}

async function sweep(run?: string): Promise<void> {
  const { dockerode } = (await getContainerRuntimeClient()).container;
  const label = run === undefined ? `${TEST_LABEL}=storage-s3` : `${RUN_LABEL}=${run}`;
  const containers = await dockerode.listContainers({ all: true, filters: { label: [label] } });
  for (const info of containers) {
    if (run === undefined && Date.now() - info.Created * 1000 <= STALE_MS) continue;
    await dockerode
      .getContainer(info.Id)
      .remove({ force: true, v: true })
      .catch(() => undefined);
  }
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const run = randomUUID();
  project.provide("pitrusTestRun", run);
  await sweep();
  return () => sweep(run);
}
