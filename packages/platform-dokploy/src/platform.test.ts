import {
  databaseRef,
  type JobTask,
  type PlatformSession,
  type PlatformStep,
  placeRef,
  resourceName,
  Secret,
  serverRef,
} from "@pitrus/core";
import { platformContract } from "@pitrus/core/testing";
import { describe, expect, it } from "vitest";

import { PANEL_SERVER, serverRefShown } from "./names.js";
import { DokployPlatform } from "./platform.js";
import { logLines } from "./resources.js";
import { statusOf } from "./session.js";
import type { PostgresService } from "./resources.js";
import { CONTRACT_FILE, CONTRACT_SETTINGS, fillTask } from "../test/postgres-tasks.js";

const platform = new DokployPlatform({ url: "https://panel.invalid" });

describe("manual mode", () => {
  // The contract's first check only describes steps: it runs without the platform.
  const [describes] = platformContract;
  it(describes?.name ?? "describes", async () => {
    await describes?.run({
      platform,
      session: {} as PlatformSession,
      existing: databaseRef("postgres:p1"),
      foreignNamed: "pitrus-contract-s08-foreign" as never,
      server: PANEL_SERVER,
      serverName: undefined,
      notCopied: [],
      agentImage: "busybox:1.37",
      otherAgentImage: "busybox:1.36",
      rendered: CONTRACT_SETTINGS,
      copyStartup: (original) => original,
      file: CONTRACT_FILE,
      seed: { fill: (dataPath) => fillTask(dataPath, "app", "m"), verify: () => fillTask("/d", "app", "m") },
      unique: "s08offline",
    });
  });

  it("has the person mark a database before starting it, as apply does", () => {
    const instruction = platform.describe(
      { kind: "start-database", database: { name: resourceName({ purpose: "restore", owner: "p1" }) } },
      {},
    );
    expect(instruction.values.description).toBe("Created by Pitrus. Started by Pitrus.");
  });

  it("gives the person the restored start-up of a copy, its secrets shown on request", () => {
    const name = resourceName({ purpose: "restore", owner: "p1" });
    const instruction = platform.describe(
      {
        kind: "create-database",
        name,
        like: databaseRef("postgres:p1"),
        startup: {
          channel: "arguments",
          command: ["postgres"],
          arguments: ["-c", "shared_buffers=256MB", "-c", "application_name=two words"],
          environment: [{ name: "TZ", value: Secret.of("UTC") }],
        },
      },
      {},
    );
    expect(instruction.asks).toEqual(["database", "dataVolumes", "host", "image"]);
    expect(instruction.values.name).toBe(name);
    expect(instruction.values.command).toBeInstanceOf(Secret);
    expect((instruction.values.arguments as Secret).reveal()).toBe(
      "-c\nshared_buffers=256MB\n-c\napplication_name=two words",
    );
    const [file] = instruction.files;
    expect(file?.name).toBe("environment");
    expect((file?.content as Secret).reveal()).toBe("TZ='UTC'");
  });

  it("has the person empty a database's data volume by the wipe job before deleting it", () => {
    const name = resourceName({ purpose: "restore", owner: "p1" });
    const step: PlatformStep = { kind: "delete-database", database: { name } };
    const unknown = platform.describe(step, {});
    expect(unknown.missing).toEqual(["image", "dataVolumes", "server"]);
    const instruction = platform.describe(step, {
      [`name:${name}`]: {
        ref: databaseRef("postgres:p1"),
        image: "postgres:18",
        dataVolumes: ["restored-data"],
        server: serverRef("server-2"),
      },
    });
    expect(instruction.missing).toEqual([]);
    expect(instruction.message).toBe("dokploy.delete-database");
    expect(instruction.values).toMatchObject({
      database: `name:${name}`,
      name: `${name}--wipe`,
      description: "Created by Pitrus.",
      deleteVolumes: "true",
      server: "server-2",
      nextTo: `name:${name}`,
    });
    const [file] = instruction.files;
    expect(file?.name).toBe("compose.yml");
    expect(file?.content).toContain('entrypoint: ["sh", "/pitrus/wrapper.sh", "wipe"]');
    expect(file?.content).toContain('  data:\n    name: "restored-data"');
  });

  it("has the person stop a database, named as the step names it", () => {
    const instruction = platform.describe({ kind: "stop-database", database: { ref: databaseRef("postgres:p1") } }, {});
    expect(instruction.message).toBe("dokploy.stop-database");
    expect(instruction.values).toEqual({ database: "ref:postgres:p1" });
    expect(instruction.missing).toEqual([]);
  });

  it("refuses to describe the deletion of a database named by its reference only", () => {
    expect(() =>
      platform.describe({ kind: "delete-database", database: { ref: databaseRef("postgres:p1") } }, {}),
    ).toThrow(/named by its name/u);
  });

  it("places the agent in the place it is given, on its server", () => {
    const agent = {
      name: resourceName({ purpose: "agent", owner: "s1" }),
      server: PANEL_SERVER,
      image: "agent:1",
      settings: [],
    };
    const placed = platform.describe({ kind: "deploy-agent", agent: { ...agent, placeRef: placeRef("env-1") } }, {});
    // The panel's own server is the one Dokploy's dialog offers first: no server is shown.
    expect(placed.values).toMatchObject({ environment: "env-1" });
    expect(placed.values.server).toBeUndefined();
    // A server the person named shows by that name, as Dokploy's dialog lists it.
    const named = platform.describe({ kind: "deploy-agent", agent: { ...agent, server: serverRefShown("north") } }, {});
    expect(named.values.server).toBe("north");
    // Without a place, the environment given to the adapter, if any.
    expect(platform.describe({ kind: "deploy-agent", agent }, {}).values.environment).toBe("<missing>");
  });

  it("has the person change the service of an agent already there, whole, for another version", () => {
    const agent = {
      name: resourceName({ purpose: "agent", owner: "s1" }),
      server: PANEL_SERVER,
      placeRef: placeRef("env-1"),
      image: "agent:2",
      settings: [{ name: "KEY", value: Secret.of("held") }],
    };
    const replaced = platform.describe({ kind: "deploy-agent", agent, replaces: true }, {});
    expect(replaced.message).toBe("dokploy.replace-agent");
    // The same values and files as for a new one: the whole compose file and environment take the place of the former.
    expect(replaced).toEqual({
      ...platform.describe({ kind: "deploy-agent", agent }, {}),
      message: "dokploy.replace-agent",
    });
  });

  it("has the person delete a job or the agent on the server the step names", () => {
    const name = resourceName({ purpose: "restore", owner: "s2" });
    for (const kind of ["delete-job", "delete-agent"] as const) {
      expect(platform.describe({ kind, name, server: serverRef("server-2") }, {}).values).toMatchObject({
        name,
        server: "server-2",
        deleteVolumes: "true",
      });
      expect(platform.describe({ kind, name, server: PANEL_SERVER }, {}).values.server).toBeUndefined();
      expect(platform.describe({ kind, name, server: serverRefShown("north") }, {}).values.server).toBe("north");
    }
  });

  it("places a job on its database's server, and gives its environment as the text to paste", () => {
    const name = resourceName({ purpose: "restore", owner: "p2" });
    const only: JobTask = {
      name: "only",
      image: "agent",
      script: "true",
      variables: [{ name: "KEY", value: Secret.of('a #b "c" \\d') }],
      network: false,
      after: [],
    };
    const job: PlatformStep = {
      kind: "run-job",
      job: {
        name,
        database: { ref: databaseRef("postgres:p1") },
        agentImage: "busybox:1.37",
        tasks: [only],
      },
    };
    expect(platform.describe(job, {}).missing).toEqual(["server"]);
    const instruction = platform.describe(job, { "ref:postgres:p1": { server: PANEL_SERVER } });
    expect(instruction.missing).toEqual([]);
    expect(instruction.values).toMatchObject({ nextTo: "ref:postgres:p1" });
    expect(instruction.values.server).toBeUndefined();
    const environment = instruction.files.find((file) => file.name === "environment")?.content;
    expect(environment).toBeInstanceOf(Secret);
    expect(environment instanceof Secret ? environment.reveal() : "").toBe(`PITRUS_ONLY__KEY='a #b "c" \\d'`);
    expect(Object.keys(instruction.values).filter((key) => key.startsWith("environment."))).toEqual([]);
    const refused: PlatformStep = {
      kind: "run-job",
      job: {
        name,
        database: { ref: databaseRef("postgres:p1") },
        agentImage: "busybox:1.37",
        tasks: [{ ...only, variables: [{ name: "KEY", value: Secret.of("${HOME}") }] }],
      },
    };
    expect(() => platform.describe(refused, {})).toThrow(/would change or refuse/u);
  });

  it("names Dokploy's channel of settings", () => {
    expect(platform.capabilities.settingsChannel).toBe("arguments");
  });
});

function postgres(applicationStatus: string, description?: string): PostgresService {
  return { applicationStatus, description } as PostgresService;
}

describe("the status of a database", () => {
  it("follows Dokploy's applicationStatus", () => {
    expect(statusOf(postgres("done"))).toBe("running");
    expect(statusOf(postgres("running"))).toBe("starting");
    expect(statusOf(postgres("error"))).toBe("failed");
  });

  it("tells a never-started database only for those Pitrus created and has not started", () => {
    expect(statusOf(postgres("idle", "Created by Pitrus."))).toBe("never-started");
    expect(statusOf(postgres("idle", "Created by Pitrus. Started by Pitrus."))).toBe("stopped");
    expect(statusOf(postgres("idle"))).toBe("stopped");
  });
});

describe("container logs", () => {
  it("drop the timestamp Docker puts first, and the empty last line", () => {
    expect(logLines("2026-12-19T10:06:14.113548474Z hello\n2026-12-19T10:06:15.1Z pitrus-job-result a 0\n")).toEqual([
      "hello",
      "pitrus-job-result a 0",
    ]);
  });
});

describe("the platform contract's clean-up", () => {
  it("reports the failure of a check first, with the failure of its clean-up after it", async () => {
    const check = platformContract.find((item) => item.name.startsWith("deploys the agent"));
    const session = {
      readDatabase: () => Promise.resolve({ placeRef: "environment-1" }),
      observe: (step: PlatformStep) =>
        Promise.reject(new Error(step.kind === "deploy-agent" ? "The body failed." : "The clean-up failed.")),
    } as unknown as PlatformSession;
    const failure: unknown = await check
      ?.run({
        platform,
        session,
        existing: databaseRef("postgres:p1"),
        foreignNamed: resourceName({ purpose: "contract", owner: "s08", detail: "foreign" }),
        server: PANEL_SERVER,
        serverName: undefined,
        notCopied: [],
        agentImage: "busybox:1.37",
        otherAgentImage: "busybox:1.36",
        rendered: CONTRACT_SETTINGS,
        copyStartup: (original) => original,
        file: CONTRACT_FILE,
        seed: { fill: (dataPath) => fillTask(dataPath, "app", "m"), verify: () => fillTask("/d", "app", "m") },
        unique: "cleanup",
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(AggregateError);
    const aggregate = failure as AggregateError;
    expect(aggregate.message).toMatch(/^The body failed\. Cleaning up afterwards failed too \(1\)\.$/u);
    expect(aggregate.errors.map((error: Error) => error.message)).toEqual(["The body failed.", "The clean-up failed."]);
  });
});
