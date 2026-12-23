import { Secret, type StartupVariable } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import type { PostgresService } from "./resources.js";
import { dokployVariables, reportedStartup, storedStartup } from "./startup.js";

interface Shared {
  readonly project?: string;
  readonly environment?: string;
  readonly password?: string;
}

function database(raw: Record<string, unknown>, args: string[] = ["-c", "work_mem=8MB"], shared: Shared = {}) {
  const service: PostgresService = {
    postgresId: "p1",
    name: "orders",
    appName: "orders-abc",
    description: undefined,
    image: "postgres:17",
    databaseName: "app",
    databaseUser: "app",
    databasePassword: shared.password === undefined ? undefined : Secret.of(shared.password),
    args,
    environmentId: "e1",
    serverId: undefined,
    serverName: undefined,
    applicationStatus: "done",
    place: ["project", "production"],
    mounts: [],
    onPlatformNetwork: true,
    sharedVariables: {
      project: Secret.of(shared.project ?? ""),
      environment: Secret.of(shared.environment ?? ""),
    },
    raw: { args, ...raw },
  };
  return service;
}

/** The variables of the start-up but the main database and user, which Dokploy sets first. */
function variables(startup: { environment?: readonly StartupVariable[] }): [string, string][] {
  return (startup.environment ?? [])
    .filter((variable) => variable.name !== "POSTGRES_DB" && variable.name !== "POSTGRES_USER")
    .map((variable) => [variable.name, variable.value.reveal()]);
}

function unread(startup: { environment?: readonly StartupVariable[] }): string | undefined {
  return startup.environment?.find((variable) => variable.unread !== undefined)?.unread;
}

describe("the start-up Dokploy runs", () => {
  it("reports a command split as Dokploy splits it, and none for an empty field", () => {
    expect(reportedStartup(database({ command: "docker-entrypoint.sh postgres -c x=1" }))).toMatchObject({
      channel: "arguments",
      command: ["docker-entrypoint.sh", "postgres", "-c", "x=1"],
      arguments: ["-c", "work_mem=8MB"],
    });
    // Two spaces give an empty word, as Docker gets it: the engine refuses it.
    expect(reportedStartup(database({ command: "postgres  -c x=1" }))).toMatchObject({
      command: ["postgres", "", "-c", "x=1"],
    });
    for (const command of ["", null, undefined]) {
      const startup = reportedStartup(database({ command }));
      expect(startup.channel === "arguments" && startup.command).toBe(undefined);
    }
  });

  it("reports the variables Dokploy gives the container, as dotenv 16.4.5 reads them, after its own", () => {
    const startup = reportedStartup(
      database(
        {
          env: [
            "# A comment",
            "",
            "TZ=Europe/Paris",
            "export PGDATA=/var/lib/postgresql/data/pgdata",
            "QUOTED='a # b'",
            'DOUBLE="line\\nbreak"',
            "PLAIN=value # comment",
            "NO_EQUAL",
            "OPEN='never closed",
          ].join("\n"),
        },
        undefined,
        { password: "main-secret" },
      ),
    );
    expect(startup.environment?.map((variable) => variable.name).slice(0, 3)).toEqual([
      "POSTGRES_DB",
      "POSTGRES_USER",
      "POSTGRES_PASSWORD",
    ]);
    expect(variables(startup)).toEqual([
      ["POSTGRES_PASSWORD", "main-secret"],
      ["TZ", "Europe/Paris"],
      ["PGDATA", "/var/lib/postgresql/data/pgdata"],
      ["QUOTED", "a # b"],
      ["DOUBLE", "line\nbreak"],
      ["PLAIN", "value"],
      ["OPEN", "'never closed"],
    ]);
    expect(startup.environment?.every((variable) => variable.value instanceof Secret)).toBe(true);
    // Without the password, its line is left out, as the key may not read it.
    expect(variables(reportedStartup(database({ env: "" })))).toEqual([]);
  });

  it("ends a line at a carriage return alone, as dotenv does: a variable of the loader there is seen", () => {
    expect(variables(reportedStartup(database({ env: "A=1\rLD_PRELOAD=/tmp/evil.so" })))).toEqual([
      ["A", "1"],
      ["LD_PRELOAD", "/tmp/evil.so"],
    ]);
    expect(variables(reportedStartup(database({ env: "A=1\r\nB=2" })))).toEqual([
      ["A", "1"],
      ["B", "2"],
    ]);
  });

  it("ends a value without quotes at any #, which can take a data directory out of its folder", () => {
    expect(variables(reportedStartup(database({ env: "PGDATA=/var/lib/postgresql/data/pgdata#x" })))).toEqual([
      ["PGDATA", "/var/lib/postgresql/data/pgdata"],
    ]);
    expect(variables(reportedStartup(database({ env: "PGDATA=/var/lib/postgresql/data/..#x" })))).toEqual([
      ["PGDATA", "/var/lib/postgresql/data/.."],
    ]);
  });

  it("keeps the last line of a name, as the container gets it", () => {
    expect(
      variables(
        reportedStartup(database({ env: "PGDATA=/var/lib/postgresql/data/a\nPGDATA=/var/lib/postgresql/data/b" })),
      ),
    ).toEqual([["PGDATA", "/var/lib/postgresql/data/b"]]);
    // A line of the database's own wins over Dokploy's.
    expect(reportedStartup(database({ env: "POSTGRES_USER=other" })).environment?.[1]?.value.reveal()).toBe("other");
  });

  it("resolves the references of the project, the environment and the database's own, as Dokploy does", () => {
    const startup = reportedStartup(
      database(
        { env: "PGDATA=/var/lib/postgresql/data/${{project.SUB}}\nZONE=${{environment.ZONE}}\nWHO=${{POSTGRES_USER}}" },
        undefined,
        { project: "SUB=pgdata", environment: "ZONE=UTC" },
      ),
    );
    expect(variables(startup)).toEqual([
      ["PGDATA", "/var/lib/postgresql/data/pgdata"],
      ["ZONE", "UTC"],
      ["WHO", "app"],
    ]);
    // The project's value is resolved again by the later references, in Dokploy's order.
    expect(dokployVariables("A=${{project.X}}", "X=${{environment.Y}}", "Y=deep")).toEqual({
      variables: new Map([["A", "deep"]]),
    });
  });

  it("cannot tell the variables where Dokploy would fail, nor where a reference names no variable of its own", () => {
    const cases: [string, Shared][] = [
      ["PGDATA=/var/lib/postgresql/data/${{project.MISSING}}", {}],
      ["A=${{environment.MISSING}}", { environment: "OTHER=1" }],
      ["A=${{MISSING}}", {}],
      ["A=${{constructor}}", {}],
      ["A=${{project.toString}}", { project: "B=1" }],
      ["A=${{vault.db/password}}", {}],
      ["A=1\nenc:v1:abc", {}],
      ["A=${{project.X}}", { project: "X=${{vault.y}}" }],
      ["A=1", { environment: "B=2\n  enc:v1:abc" }],
      // Without the password, which the key does not read, a reference to it is not resolved.
      ["A=${{POSTGRES_PASSWORD}}", {}],
    ];
    for (const [env, shared] of cases) {
      const startup = reportedStartup(database({ env }, undefined, shared));
      expect(unread(startup), env).toMatch(/cannot resolve/u);
      expect(startup.environment).toHaveLength(1);
      expect(JSON.stringify(unread(startup))).not.toMatch(/MISSING|vault\.db|abc/u);
    }
  });

  it("gives a copy the start-up's fields, the original's env without the lines of the variables left out", () => {
    const original = database({
      command: "docker-entrypoint.sh postgres -c archive_command=true",
      env: "# Settings\nTZ=UTC\nLD_PRELOAD=/tmp/evil.so\nPGDATA=/var/lib/postgresql/data/pgdata",
    });
    const reported = reportedStartup(original);
    const environment = (reported.environment ?? []).filter((variable) => variable.name !== "LD_PRELOAD");
    expect(
      storedStartup(original, {
        channel: "arguments",
        command: ["docker-entrypoint.sh", "postgres"],
        arguments: ["-c", "work_mem=8MB"],
        environment,
      }),
    ).toEqual({
      command: "docker-entrypoint.sh postgres",
      args: ["-c", "work_mem=8MB"],
      env: "# Settings\nTZ=UTC\nPGDATA=/var/lib/postgresql/data/pgdata",
    });
    // What the start-up keeps as it is stays as Dokploy stored it.
    const plain = database({ command: null, env: null });
    expect(storedStartup(plain, reportedStartup(plain))).toEqual({
      command: null,
      args: ["-c", "work_mem=8MB"],
      env: null,
    });
    expect(storedStartup(original, { ...reported, environment: reported.environment ?? [] }).env).toBe(
      original.raw.env,
    );
    // A derived start-up only leaves variables out.
    expect(() =>
      storedStartup(original, { ...reported, environment: [{ name: "NEW", value: Secret.of("1") }] }),
    ).toThrow(/without the variables/u);
    expect(() => storedStartup(original, { channel: "configuration-file", lines: [] })).toThrow();
  });

  it("gives a copy an env that yields its start-up's variables exactly, or refuses", () => {
    // A carriage return alone ends the line of the loader's variable: it leaves with it, the other line stays.
    const crossed = database({ env: "A=1\rLD_PRELOAD=/tmp/evil.so" });
    const kept = (reportedStartup(crossed).environment ?? []).filter((variable) => variable.name !== "LD_PRELOAD");
    const stored = storedStartup(crossed, { channel: "arguments", arguments: [], environment: kept });
    expect(stored.env).toBe("A=1");
    expect(variables(reportedStartup(database({ env: stored.env })))).toEqual([["A", "1"]]);
    // A quoted value over two lines keeps its lines; one that leaves would leave a line that sets another variable:
    // refused rather than written wrong.
    const multiline = database({ env: 'KEEP="a\nLD_PRELOAD=/tmp/evil.so"\nBASH_ENV=/x' });
    const left = (reportedStartup(multiline).environment ?? []).filter((variable) => variable.name !== "BASH_ENV");
    expect(storedStartup(multiline, { channel: "arguments", arguments: [], environment: left }).env).toBe(
      'KEEP="a\nLD_PRELOAD=/tmp/evil.so"',
    );
    const split = database({ env: 'GONE="a\nX=b"\nKEEP=1' });
    const withoutGone = (reportedStartup(split).environment ?? []).filter((variable) => variable.name !== "GONE");
    expect(() => storedStartup(split, { channel: "arguments", arguments: [], environment: withoutGone })).toThrow(
      /without the variables/u,
    );
    // References stay references in the copy's env, which Dokploy resolves as for the original.
    const referring = database({ env: "PGDATA=${{project.DIR}}\nLD_AUDIT=x" }, undefined, { project: "DIR=/d/p" });
    const withoutAudit = (reportedStartup(referring).environment ?? []).filter(
      (variable) => variable.name !== "LD_AUDIT",
    );
    expect(storedStartup(referring, { channel: "arguments", arguments: [], environment: withoutAudit }).env).toBe(
      "PGDATA=${{project.DIR}}",
    );
  });
});
