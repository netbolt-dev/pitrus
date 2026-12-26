// A creation Dokploy leaves unanswered (ADR 0014, amendment of 2026-12-20, "a Dokploy out of reach for a while"): the
// service found by its name is taken only if Pitrus created it, never one of the same name a person made meanwhile,
// and a database whose creation's answer was lost is found and not created twice.
import { type Applicable, type JobTask, type PlatformStep, resourceName, Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { FAKE_ENVIRONMENT, FAKE_KEY, FakeDokploy, type FakePostgres } from "../test/fake-dokploy.js";
import { CREATED_MARK, postgresRef } from "./names.js";
import { DokployPlatform } from "./platform.js";
import type { DokploySession } from "./session.js";

function task(name: string, script: string): JobTask {
  return { name, image: "agent", script, variables: [], network: false, after: [] };
}

function sampleJob(original: FakePostgres, owner: string): PlatformStep {
  return {
    kind: "run-job",
    job: {
      name: resourceName({ purpose: "restore", owner }),
      database: { ref: postgresRef(original.postgresId) },
      agentImage: "busybox:1.37",
      tasks: [task("only", "echo 'ran'")],
    },
  };
}

/** A session whose sleep runs `hook` once, right after the call `after` was made. */
function setUp(): {
  fake: FakeDokploy;
  session: DokploySession;
  original: FakePostgres;
  arm: (after: string, hook: () => Promise<void>) => void;
} {
  const fake = new FakeDokploy();
  const original = fake.addPostgres({ name: "orders", deployed: true });
  let armed: { after: string; hook: () => Promise<void> } | undefined;
  const platform = new DokployPlatform({
    url: "https://dokploy.invalid",
    agentEnvironment: FAKE_ENVIRONMENT,
    fetch: fake.fetch,
    now: fake.now,
    sleep: async (ms) => {
      if (armed !== undefined && fake.calls.at(-1) === armed.after) {
        const { hook } = armed;
        armed = undefined;
        await hook();
      }
      await fake.sleep(ms);
    },
    log: () => undefined,
  });
  return {
    fake,
    session: platform.open(Secret.of(FAKE_KEY)),
    original,
    arm: (after, hook) => {
      armed = { after, hook };
    },
  };
}

const applicable = async (session: DokploySession, step: PlatformStep): Promise<Applicable> => {
  const observed = await session.observe(step);
  if (observed.state !== "pending" && observed.state !== "unknown") throw new Error(`${step.kind} is not pending.`);
  return observed;
};

describe("a creation left unanswered", () => {
  it("never takes a service of the same name that Pitrus did not create", async () => {
    const { fake, session, original, arm } = setUp();
    const step = sampleJob(original, "r1");
    if (step.kind !== "run-job") throw new Error("No job.");
    const observed = await applicable(session, step);
    fake.dropCallsTo("compose.create");
    // While the call is lost, the person creates a service of that name.
    arm("POST compose.create", () => {
      fake.composes.set("compose-users", {
        composeId: "compose-users",
        name: step.job.name,
        appName: "users-app",
        environmentId: FAKE_ENVIRONMENT,
        serverId: null,
        description: "The user's.",
        sourceType: "raw",
        composeFile: "users: compose",
        env: "USER=1",
      });
      return Promise.resolve();
    });
    await expect(session.apply(step, observed)).rejects.toMatchObject({ route: "compose.create", status: 0 });
    expect(fake.composes.get("compose-users")).toMatchObject({ composeFile: "users: compose", env: "USER=1" });
    expect(fake.calls.filter((call) => call === "POST compose.update" || call === "POST compose.deploy")).toEqual([]);
  });

  it("never takes a database of the same name that Pitrus did not create", async () => {
    const { fake, session, original, arm } = setUp();
    const step: PlatformStep = {
      kind: "create-database",
      name: resourceName({ purpose: "restore", owner: "r2" }),
      like: postgresRef(original.postgresId),
    };
    const observed = await applicable(session, step);
    fake.dropCallsTo("postgres.create");
    arm("POST postgres.create", async () => {
      await fake.fetch(new URL("https://dokploy.invalid/api/postgres.create"), {
        method: "POST",
        headers: { "x-api-key": FAKE_KEY, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          name: step.name,
          appName: "users-db",
          description: "The user's.",
          databaseName: "users",
          databaseUser: "users",
          databasePassword: "users password",
          dockerImage: "postgres:18",
          environmentId: FAKE_ENVIRONMENT,
        }),
      });
    });
    await expect(session.apply(step, observed)).rejects.toMatchObject({ route: "postgres.create", status: 0 });
    const users = [...fake.postgres.values()].filter((database) => database.name === step.name);
    expect(users.map((database) => database.description)).toEqual(["The user's."]);
    expect(fake.calls.filter((call) => call === "POST postgres.update" || call === "POST mounts.create")).toEqual([]);
  });

  it("finds a database whose creation's answer was lost, and never creates it twice", async () => {
    const { fake, session, original } = setUp();
    const step: PlatformStep = {
      kind: "create-database",
      name: resourceName({ purpose: "restore", owner: "r3" }),
      like: postgresRef(original.postgresId),
    };
    const observed = await applicable(session, step);
    fake.loseAnswersOf("postgres.create");
    await session.apply(step, observed);
    expect(fake.calls.filter((call) => call === "POST postgres.create")).toHaveLength(1);
    const copies = [...fake.postgres.values()].filter((database) => database.name === step.name);
    expect(copies).toHaveLength(1);
    expect(copies[0]?.description?.startsWith(CREATED_MARK)).toBe(true);
  });
});
