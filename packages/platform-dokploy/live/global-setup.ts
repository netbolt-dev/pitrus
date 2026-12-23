// Runs once around the live tests: prepares the test project and the member's access, takes the inventory of the test
// Dokploy, and afterwards deletes whatever the tests left, even after a failure, then proves it by a second inventory.

import type { TestProject } from "vitest/node";

import {
  inventory,
  memberClient,
  memberPermissions,
  ownerClient,
  prepareTestProject,
  readTestAccess,
  rightsLock,
  settleMemberServices,
  sweep,
} from "./test-dokploy.js";

declare module "vitest" {
  export interface ProvidedContext {
    testEnvironment: string;
  }
}

function show(title: string, lines: readonly string[]): void {
  console.log(`\n${title}:\n${lines.map((line) => `  ${line}`).join("\n")}`);
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const access = readTestAccess();
  const owner = ownerClient(access);
  const member = memberClient(access);
  const prepared = await prepareTestProject(access);
  const services = (await memberPermissions(member)).accessedServices;
  const before = await inventory(owner);
  show("Test Dokploy before the live tests", before);
  project.provide("testEnvironment", prepared.environmentId);

  return async () => {
    const left = await sweep(owner, prepared.environmentId);
    await settleMemberServices(owner, member, services, rightsLock(access.url));
    if (left.length > 0) show("Left by the tests and deleted now", left);
    const after = await inventory(owner);
    show("Test Dokploy after the live tests", after);
    const same = before.length === after.length && before.every((line, index) => line === after[index]);
    console.log(same ? "\nThe inventory after is the inventory before." : "\nThe inventory after DIFFERS from before.");
    if (!same) {
      throw new Error("The live tests left the test Dokploy different from how they found it.");
    }
  };
}
