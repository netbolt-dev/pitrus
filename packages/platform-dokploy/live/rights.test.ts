// The member's rights around a run of the live tests, against a fake Dokploy: what the run gave is taken back, what
// another trial gave meanwhile stays, and every change is made under the lock apps/live shares.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dokployLockName } from "../src/folder-lock.js";
import { grantMember, rightsLock, settleMemberServices, type TestClient } from "./test-dokploy.js";

const DOKPLOY = "https://dokploy.invalid";

/** A Dokploy that holds the member's lists and the services of one environment, and notes each write. */
class FakeRights {
  services: string[] = [];
  existing = new Set<string>();
  readonly writes: { readonly services: readonly string[]; readonly locked: boolean }[] = [];

  constructor(readonly lockFolder: string) {}

  #locked(): boolean {
    return existsSync(join(this.lockFolder, `${dokployLockName(DOKPLOY)}.lock`));
  }

  get member(): TestClient {
    const fake = {
      get: (route: string) => {
        if (route !== "user.get") throw new Error(`The member does not call ${route} here.`);
        return Promise.resolve({
          userId: "member-1",
          accessedProjects: ["project-1"],
          accessedEnvironments: ["environment-1"],
          accessedServices: [...this.services],
          accessedGitProviders: [],
          accessedServers: [],
          canCreateServices: true,
        });
      },
    };
    return fake as unknown as TestClient;
  }

  get owner(): TestClient {
    const fake = {
      get: (route: string) => {
        if (route !== "project.all") throw new Error(`The owner does not call ${route} here.`);
        const postgres = [...this.existing].map((postgresId) => ({ postgresId }));
        return Promise.resolve([
          { projectId: "project-1", environments: [{ environmentId: "environment-1", postgres }] },
        ]);
      },
      post: (route: string, body: { readonly accessedServices: readonly string[] }) => {
        if (route !== "user.assignPermissions") throw new Error(`The owner does not call ${route} here.`);
        this.services = [...body.accessedServices];
        this.writes.push({ services: this.services, locked: this.#locked() });
        return Promise.resolve(undefined);
      },
    };
    return fake as unknown as TestClient;
  }
}

describe("the member's rights around a run of the live tests", () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "pitrus-rights-"));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("keeps the rights another trial gave during the run, and takes back only the run's own", async () => {
    const dokploy = new FakeRights(folder);
    const lock = rightsLock(DOKPLOY, folder);
    dokploy.services = ["prototype-db"];
    dokploy.existing = new Set(["prototype-db"]);
    const before = [...dokploy.services];

    // The run gives the member its fixtures; another trial, meanwhile, gives its own database.
    dokploy.existing.add("run-fixture");
    await grantMember(dokploy.owner, dokploy.member, { services: ["run-fixture"] }, lock);
    dokploy.existing.add("other-trial-db");
    dokploy.services = [...dokploy.services, "other-trial-db"];

    // The run deletes what it created, then settles the member's services.
    dokploy.existing.delete("run-fixture");
    await settleMemberServices(dokploy.owner, dokploy.member, before, lock);

    expect(dokploy.services).toEqual(["prototype-db", "other-trial-db"]);
    expect(dokploy.writes.map((write) => write.locked)).toEqual([true, true]);
    // The lock is let go once the rights are written.
    expect(existsSync(join(folder, `${dokployLockName(DOKPLOY)}.lock`))).toBe(false);
  });

  it("writes nothing when the run has nothing to take back", async () => {
    const dokploy = new FakeRights(folder);
    dokploy.services = ["prototype-db", "other-trial-db"];
    dokploy.existing = new Set(dokploy.services);
    await settleMemberServices(dokploy.owner, dokploy.member, ["prototype-db"], rightsLock(DOKPLOY, folder));
    expect(dokploy.writes).toEqual([]);
    expect(dokploy.services).toEqual(["prototype-db", "other-trial-db"]);
  });
});
