// Around a run of the integration tests: gives the run its identifier, then removes the containers, networks, volumes
// and folders it started, found by their labels and prefix (test/harness.ts). Before the run, it removes those that a
// crashed run left more than three hours ago; it never touches another run in progress, nor anything else of Docker.

import { randomUUID } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getContainerRuntimeClient } from "testcontainers";
import type { TestProject } from "vitest/node";

import { RESOURCE_PREFIX, RUN_LABEL, TEST_LABEL } from "./harness.js";

const STALE_MS = 3 * 60 * 60 * 1000;

/** Removes what one run started, or, without a run, what crashed runs left long ago. */
async function sweep(run?: string): Promise<void> {
  const { dockerode } = (await getContainerRuntimeClient()).container;
  const label = run === undefined ? TEST_LABEL : `${RUN_LABEL}=${run}`;
  const old = (created: number): boolean => run !== undefined || Date.now() - created > STALE_MS;
  const containers = await dockerode.listContainers({ all: true, filters: { label: [label] } });
  for (const info of containers.filter((candidate) => old(candidate.Created * 1000))) {
    await dockerode
      .getContainer(info.Id)
      .remove({ force: true, v: true })
      .catch(() => undefined);
  }
  const { Volumes: volumes } = await dockerode.listVolumes({ filters: { label: [label] } });
  for (const volume of volumes) {
    const created = (volume as { CreatedAt?: string }).CreatedAt;
    if (!old(created === undefined ? Date.now() : Date.parse(created))) continue;
    await dockerode
      .getVolume(volume.Name)
      .remove()
      .catch(() => undefined);
  }
  const networks = await dockerode.listNetworks({ filters: { label: [label] } });
  for (const network of networks.filter((candidate) => old(Date.parse(candidate.Created)))) {
    await dockerode
      .getNetwork(network.Id)
      .remove()
      .catch(() => undefined);
  }
  if (run === undefined) {
    for (const entry of await readdir(tmpdir())) {
      if (!entry.startsWith(RESOURCE_PREFIX)) continue;
      const path = join(tmpdir(), entry);
      if (old((await stat(path)).mtimeMs)) await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const run = randomUUID();
  project.provide("pitrusTestRun", run);
  await sweep();
  return () => sweep(run);
}
