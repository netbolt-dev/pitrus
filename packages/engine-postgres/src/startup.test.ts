import {
  type CopyContext,
  type RenderedSettings,
  Secret,
  UnreadableImageError,
  UnreadableStartupError,
} from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { restoredStartup as restoredStartupFor } from "./startup.js";

const COPY: CopyContext = { image: "postgres:17", dataPath: "/var/lib/postgresql/data" };

/** The start-up of a copy on the official image of PostgreSQL 17. */
function restoredStartup(original: RenderedSettings): RenderedSettings {
  return restoredStartupFor(original, COPY);
}

const HBA = ["-c", "hba_file=/etc/pitrus/pg_hba.conf", "-c", "max_slot_wal_keep_size=2GB"];

function args(...items: string[]): RenderedSettings {
  return { channel: "arguments", arguments: items };
}

function refusal(original: RenderedSettings): string {
  try {
    restoredStartup(original);
  } catch (error) {
    expect(error).toBeInstanceOf(UnreadableStartupError);
    // On the official image, a refusal is one of the start-up: another start-up would be read.
    expect(error).not.toBeInstanceOf(UnreadableImageError);
    return (error as Error).message;
  }
  throw new Error("The start-up was not refused.");
}

describe("restoredStartup", () => {
  it("keeps the original's arguments when nothing in them runs a command", () => {
    const original = args(...HBA, "-c", "summarize_wal=on", "-B", "256MB", "-N200", "-i");
    expect(restoredStartup(original)).toEqual(original);
    expect(restoredStartup(args())).toEqual(args());
    expect(restoredStartup(args("postgres", ...HBA))).toEqual(args("postgres", ...HBA));
  });

  it("leaves out the settings that run a command or steer a recovery, in every form postgres reads", () => {
    expect(
      restoredStartup(
        args(
          ...HBA,
          "-c",
          "archive_command=cp %p /archive/%f",
          "-carchive_mode=on",
          "--archive-library=evil",
          "--archive-cleanup-command=pg_archivecleanup /archive %r",
          "-c",
          "Recovery_End_Command=touch /tmp/x",
          "--restore_command=cp /archive/%f %p",
          "-c",
          "jit_provider=../../tmp/evil",
          "-c",
          "dynamic_library_path=/tmp",
          "-c",
          "recovery_target_lsn=0/0",
          "-c",
          "primary_conninfo=host=elsewhere",
          "-c",
          "plperl.on_init=system('x')",
          "-c",
          "work_mem=8MB",
        ),
      ),
    ).toEqual(args(...HBA, "-c", "work_mem=8MB"));
  });

  it("keeps the commands that only give the copy a secret it needs to start or to read its data", () => {
    const original = args(
      "-c",
      "ssl_passphrase_command=cat /run/secrets/key-passphrase",
      "--pgsodium.getkey-script=/usr/share/postgresql/extension/pgsodium_getkey",
    );
    expect(restoredStartup(original)).toEqual(original);
  });

  it("leaves out the settings the restore keeps off for good, so that its own files decide them", () => {
    expect(
      restoredStartup(
        args(
          "-c",
          "max_logical_replication_workers=4",
          "-c",
          "synchronous_standby_names=*",
          "-c",
          "cron.launch_active_jobs=on",
          "-c",
          "timescaledb.max_background_workers=8",
          "-c",
          "ssl_sni=on",
          "-c",
          "hosts_file=/var/lib/postgresql/data/hosts",
        ),
      ),
    ).toEqual(args("-c", "hosts_file=/var/lib/postgresql/data/hosts"));
  });

  it("takes the libraries that act outside, and pg_cron, out of shared_preload_libraries", () => {
    expect(
      restoredStartup(
        args(
          "-c",
          "shared_preload_libraries=pg_stat_statements,pg_net,PG_CRON.so, pglogical,pgautofailover",
          "-c",
          "work_mem=8MB",
        ),
      ),
    ).toEqual(args("-c", "shared_preload_libraries=pg_stat_statements", "-c", "work_mem=8MB"));
    expect(restoredStartup(args("-cshared_preload_libraries=citus"))).toEqual(args("-cshared_preload_libraries="));
    expect(restoredStartup(args("--shared-preload-libraries=timescaledb,bdr"))).toEqual(
      args("--shared-preload-libraries=timescaledb"),
    );
    expect(restoredStartup(args("-c", "shared_preload_libraries=timescaledb"))).toEqual(
      args("-c", "shared_preload_libraries=timescaledb"),
    );
  });

  it("leaves out a list of libraries that names a path, a quote or an escape", () => {
    expect(
      restoredStartup(
        args(
          "-c",
          "shared_preload_libraries=/tmp/evil",
          "-c",
          "session_preload_libraries='x'",
          "-c",
          "local_preload_libraries=$libdir/plugins/x",
          "-c",
          "oauth_validator_libraries=..\\x",
        ),
      ),
    ).toEqual(args());
  });

  it("reads a command of the image's entry point or of the server, and keeps it, its own settings neutralized", () => {
    expect(
      restoredStartup({
        channel: "arguments",
        command: ["docker-entrypoint.sh", "postgres", "-c", "archive_command=cp", "-c"],
        arguments: ["archive_mode=on", ...HBA],
      }),
    ).toEqual({ channel: "arguments", command: ["docker-entrypoint.sh", "postgres"], arguments: HBA });
    expect(
      restoredStartup({
        channel: "arguments",
        command: ["/usr/local/bin/docker-entrypoint.sh", "-c", "shared_preload_libraries=pg_net"],
        arguments: [],
      }),
    ).toEqual({
      channel: "arguments",
      command: ["/usr/local/bin/docker-entrypoint.sh", "-c", "shared_preload_libraries="],
      arguments: [],
    });
    expect(
      restoredStartup({
        channel: "arguments",
        command: ["/usr/lib/postgresql/17/bin/postgres", "-p", "5433"],
        arguments: HBA,
      }),
    ).toEqual({
      channel: "arguments",
      command: ["/usr/lib/postgresql/17/bin/postgres", "-p", "5433"],
      arguments: HBA,
    });
  });

  it("refuses a command of the user's own, an option or an argument it does not read", () => {
    for (const original of [
      { channel: "arguments", command: ["bash", "-c", "postgres -c archive_command=x"], arguments: [] },
      { channel: "arguments", command: ["docker-entrypoint.sh"], arguments: [] },
      { channel: "arguments", command: ["docker-entrypoint.sh", "sh"], arguments: [] },
      { channel: "arguments", command: ["docker-entrypoint.sh", "", "postgres"], arguments: [] },
      args("sh", "-c", "postgres"),
      args("postgres", "--single"),
      args("--describe-config"),
      args("-C", "archive_command"),
      args("-c"),
      args("-c", "archive_command"),
      args("-B"),
      args("-Fi"),
      args("-c", "work_mem=8MB", "extra"),
      args("-c", "bad name=1"),
      args("-c", "work_mem=8\nMB"),
      args("-p5432\n"),
      args("-p", "5432\n"),
    ] satisfies RenderedSettings[]) {
      refusal(original);
    }
  });

  it("refuses a configuration file of its own, which the restore cannot neutralize, without quoting it", () => {
    const message = refusal(args(...HBA, "-c", "config_file=/etc/postgresql/postgresql.conf"));
    expect(message).toContain("config_file");
    expect(message).not.toContain("/etc/postgresql");
    expect(refusal(args("--config-file=/etc/x.conf"))).toBe(message);
    expect(refusal(args("-c", "include_dir=conf.d"))).toBe(message);
    // Another data directory: its postgresql.conf, mounted as it is, is read instead of the one the restore wrote.
    expect(message).toContain("-D");
    expect(message).toContain("data_directory");
    expect(refusal(args("-D", "/etc/pgconf"))).toBe(message);
    expect(refusal(args("-D/etc/pgconf"))).toBe(message);
    expect(refusal(args("-c", "data_directory=/etc/pgconf"))).toBe(message);
    expect(refusal(args("--data-directory=/etc/pgconf"))).toBe(message);
    expect(
      refusal({ channel: "arguments", command: ["/usr/lib/postgresql/17/bin/postgres", "-D", "/data"], arguments: [] }),
    ).toBe(message);
    expect(refusal({ channel: "configuration-file", lines: ["data_directory = '/etc/pgconf'"] })).toBe(message);
  });

  it("quotes nothing of the start-up in a refusal", () => {
    for (const original of [
      { channel: "arguments", command: ["run-secret-thing", "--password=hunter2"], arguments: [] },
      args("--secret-flag"),
      args("-c", "password=hunter2", "trailing-hunter2"),
      { channel: "configuration-file", lines: ["password = E'hunter2'"] },
    ] satisfies RenderedSettings[]) {
      const message = refusal(original);
      expect(message).not.toMatch(/hunter2|secret|run-/u);
    }
  });

  it("reads the lines of a configuration file as the engine writes them, and neutralizes them the same way", () => {
    expect(
      restoredStartup({
        channel: "configuration-file",
        lines: [
          "# The settings of Pitrus.",
          "hba_file = '/etc/pitrus/pg_hba.conf'",
          "archive_command = 'cp %p /archive/%f'",
          "Archive_Mode on",
          "shared_preload_libraries = 'pg_stat_statements, pg_net'  # comment",
          "work_mem = 8MB",
          "",
        ],
      }),
    ).toEqual({
      channel: "configuration-file",
      lines: [
        "# The settings of Pitrus.",
        "hba_file = '/etc/pitrus/pg_hba.conf'",
        "shared_preload_libraries = 'pg_stat_statements'",
        "work_mem = 8MB",
        "",
      ],
    });
    for (const line of ["include 'x.conf'", "x = 'a\\'b'", "\rarchive_command = 'x'", "not a setting", "a = 'b' c"]) {
      refusal({ channel: "configuration-file", lines: [line] });
    }
  });

  it("reads the official image and those built on it, and refuses another image whatever its start-up", () => {
    for (const image of [
      "postgres:17",
      "postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325",
      "docker.io/library/postgres:16.4",
      "library/postgres",
      "postgis/postgis:17-3.5",
      "pgvector/pgvector:pg17",
      "timescale/timescaledb:latest-pg17",
    ]) {
      expect(restoredStartupFor(args("-c", "work_mem=8MB"), { ...COPY, image })).toEqual(args("-c", "work_mem=8MB"));
    }
    const message = (image: string): string => {
      try {
        restoredStartupFor(args(), { ...COPY, image });
      } catch (error) {
        // A refusal of the image, which another start-up would not lift.
        if (error instanceof UnreadableImageError) return error.message;
      }
      throw new Error(`${image} is not refused as an image.`);
    };
    for (const image of [
      "bitnami/postgresql:17",
      "registry.example.org/postgres:17",
      "localhost:5000/postgres:17",
      "ghcr.io/postgres:17",
      "zalando/spilo-17:4.0",
      "postgres-custom:17",
    ]) {
      expect(message(image)).toContain("entry point");
      expect(message(image)).not.toContain(image);
    }
  });

  it("keeps the environment but the variables that load code, and a data directory only in the volume", () => {
    const environment = (...pairs: [string, string][]) =>
      pairs.map(([name, value]) => ({ name, value: Secret.of(value) }));
    const original = {
      channel: "arguments",
      arguments: [],
      environment: environment(
        ["TZ", "Europe/Paris"],
        ["LD_PRELOAD", "/tmp/evil.so"],
        ["LD_AUDIT", "/tmp/audit.so"],
        ["LD_LIBRARY_PATH", "/tmp"],
        ["GCONV_PATH", "/var/lib/postgresql/data/pgdata/gconv"],
        ["LOCPATH", "/usr/lib/locale"],
        ["TZDIR", "/usr/share/zoneinfo"],
        ["BASH_ENV", "/var/lib/postgresql/data/pgdata/evil.sh"],
        ["ENV", "/var/lib/postgresql/data/pgdata/evil.sh"],
        ["SHELLOPTS", "xtrace"],
        ["BASHOPTS", "extdebug"],
        ["PS4", "$(touch /tmp/ran)"],
        ["PYTHONPATH", "/var/lib/postgresql/data/pgdata/py"],
        ["PYTHONHOME", "/var/lib/postgresql/data/pgdata/py"],
        ["PYTHONSTARTUP", "/var/lib/postgresql/data/pgdata/start.py"],
        ["PERL5LIB", "/var/lib/postgresql/data/pgdata/pl"],
        ["PERLLIB", "/var/lib/postgresql/data/pgdata/pl"],
        ["PERL5OPT", "-Mevil"],
        ["PGDATA", "/var/lib/postgresql/data/pgdata/"],
        ["POSTGRES_INITDB_ARGS", "--data-checksums"],
      ),
    } satisfies RenderedSettings;
    expect(restoredStartup(original)).toEqual({
      channel: "arguments",
      arguments: [],
      environment: environment(
        ["TZ", "Europe/Paris"],
        // Data, not code: the locales and the time zones.
        ["LOCPATH", "/usr/lib/locale"],
        ["TZDIR", "/usr/share/zoneinfo"],
        ["PGDATA", "/var/lib/postgresql/data/pgdata/"],
        ["POSTGRES_INITDB_ARGS", "--data-checksums"],
      ),
    });
    expect(restoredStartup({ ...original, environment: environment(["PGDATA", "/var/lib/postgresql/data"]) })).toEqual({
      channel: "arguments",
      arguments: [],
      environment: environment(["PGDATA", "/var/lib/postgresql/data"]),
    });
    // The data directory elsewhere: the copy would start on an empty folder, not on what the restore filled.
    for (const folder of [
      "/var/lib/postgresql/other",
      "/var/lib/postgresql/data-other",
      "/var/lib/postgresql/data/../other",
      "/var/lib/postgresql/data/./pgdata",
      "var/lib/postgresql/data/pgdata",
      "/var/lib/postgresql/data//pgdata",
      "/var/lib/postgresql/data/pg\ndata",
      "/var/lib/postgresql/data/..",
      "/var/lib/postgresql/data/pgdata#x",
      "/var/lib/postgresql/data/${{project.SUB}}",
      "/var/lib/postgresql/data/$SUB",
      "/var/lib/postgresql/data/pg data",
      "/var/lib/postgresql/data/pg'data",
    ]) {
      const message = refusal({ channel: "arguments", arguments: [], environment: environment(["PGDATA", folder]) });
      expect(message).toContain("PGDATA");
      expect(message).not.toContain(folder);
    }
    // Each data directory is checked, where a name comes twice: the container gets the last.
    expect(
      refusal({
        channel: "arguments",
        arguments: [],
        environment: environment(["PGDATA", "/var/lib/postgresql/data/a"], ["PGDATA", "/var/lib/postgresql/other"]),
      }),
    ).toContain("PGDATA");
    // A variable the platform could not read: refused for the platform's reason.
    expect(
      refusal({
        channel: "arguments",
        arguments: [],
        environment: [{ name: "", value: Secret.of(""), unread: "The platform cannot resolve a reference." }],
      }),
    ).toBe("The platform cannot resolve a reference.");
    // A name the engine does not read.
    const secret = "a-secret-value";
    expect(
      refusal({ channel: "configuration-file", lines: [], environment: environment(["BAD NAME", secret]) }),
    ).not.toContain(secret);
  });
});
