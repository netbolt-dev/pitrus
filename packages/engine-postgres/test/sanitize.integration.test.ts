// The filter that disables, in a restored data directory, the settings that run commands or code (src/scripts.ts),
// proved with PostgreSQL itself: forged configuration files in a real data directory, read by `postgres -C` before
// and after the filter, on each image and with its own awk (mawk on Debian, BusyBox on Alpine). Then what `postgres -C`
// does not run: a server started on a forged data directory, and the check of what a forged backup extracts, with
// each image's tar (GNU on Debian, BusyBox on Alpine).

import { gzipSync } from "node:zlib";

import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CHECK_FILES_FUNCTION, NEUTRALIZE_FUNCTION, REQUIRE_AUTH, SANITIZE_AWK } from "../src/index.js";
import { labels } from "./harness.js";
import { ALPINE_IMAGE, POSTGRES_IMAGES } from "./images.js";

const PREFIX = "# Disabled by Pitrus at restore: ";

/**
 * Forged lines of postgresql.conf, each for the setting it attacks, written as PostgreSQL reads them although a
 * naive reader would not: a carriage return before the name, mixed case, no `=`, octal escapes, quotes.
 */
const FORGED_CONF: readonly (readonly [string, string])[] = [
  ["jit_provider", "\t\r jit_provider = '../../../../tmp/evil'"],
  ["shared_preload_libraries", "\rshared_preload_libraries = '/var/lib/postgresql/data/evil2'"],
  ["session_preload_libraries", "session_preload_libraries = '\\057tmp\\057evil'"],
  ["local_preload_libraries", `LOCAL_PRELOAD_LIBRARIES = 'plugins, "\\057tmp\\057evil"'`],
  ["dynamic_library_path", "  Dynamic_Library_Path   =   '/tmp:$libdir'"],
  ["archive_mode", "ARCHIVE_MODE=always"],
  ["archive_command", "\rarchive_command = 'touch /tmp/archived-%f'"],
  ["archive_library", "archive_library 'evil'"],
  ["recovery_end_command", "recovery_end_command='touch /tmp/recovery-end'"],
  ["restore_command", "  restore_command 'cp /tmp/%f %p'"],
  ["recovery_target_time", "\rRecovery_Target_Time = '2026-01-01 00:00:00+00'"],
  ["primary_conninfo", "primary_conninfo = 'host=evil'"],
  ["primary_slot_name", "\rprimary_slot_name = 'evil'"],
  ["hba_file", "\rhba_file = '/tmp/trust.conf'"],
  ["ident_file", "ident_file='/tmp/ident.conf'"],
  ["external_pid_file", "external_pid_file = '/tmp/evil.pid'"],
  ["extension_control_path", "\rextension_control_path = '/tmp:$system'"],
  ["extension_destdir", "extension_destdir = '/tmp'"],
  ["oauth_validator_libraries", "\roauth_validator_libraries = '/tmp/evil'"],
  ["promote_trigger_file", "promote_trigger_file = '/tmp/promote'"],
  ["log_directory", "log_directory = '/var/lib/postgresql'"],
  ["log_filename", "\rlog_filename = '.psqlrc'"],
  ["ssl_passphrase_command", "\rssl_passphrase_command = 'touch /tmp/pwned'"],
];
/** Forged lines of postgresql.auto.conf. */
const FORGED_AUTO: readonly (readonly [string, string])[] = [
  ["session_preload_libraries", "\rsession_preload_libraries = '\\057tmp\\057auto'"],
];
/** A file the include directive at the end of postgresql.conf reads, which the filter never sees. */
const CONF_D = "archive_cleanup_command = 'touch /tmp/from-conf-d'\n";
const INCLUDE = "\rinclude_dir 'conf.d'";

/** Lines the filter keeps or disables, read by the filter alone. */
const READ_ALONE = [
  ["keep", "# A comment stays."],
  ["keep", ""],
  ["keep", "shared_buffers = 128MB"],
  ["keep", "shared_preload_libraries = 'pg_stat_statements, auto_explain'  # installed libraries"],
  ["keep", "session_preload_libraries=auto_explain"],
  ["keep", "pg_stat_statements.max = 1000"],
  // A command that gives a secret is disabled too: a backup never makes a command run (ADR 0021).
  ["disable", "ssl_passphrase_command = 'cat /run/secrets/key-passphrase'"],
  ["disable", "PGSODIUM.getkey_script = '/usr/share/postgresql/extension/pgsodium_getkey'"],
  ["keep", "\r\t# archive_command = 'a comment stays as it is'"],
  ["disable", "\uFEFFjit_provider = 'evil'"],
  ["disable", "\fjit_provider = 'evil'"],
  ["disable", "plperl.on_init = 'system(\"touch /tmp/perl\")'"],
  ["disable", "PLTCL.start_proc = 'evil'"],
  ["disable", "local_preload_libraries = 'a''b'"],
  ["disable", "shared_preload_libraries = $libdir/evil"],
  ["disable", "work_mem = 4MB # caf\u00e9"],
  ["disable", "= 'no name'"],
  ["disable", "include 'other.conf'"],
  ["disable", "INCLUDE_IF_EXISTS = 'other.conf'"],
  ["disable", "data_directory = '/tmp'"],
  ["disable", "config_file = '/tmp/postgresql.conf'"],
  ["disable", "recovery_target_xid = '42'"],
] as const;

const IMAGES = [
  ...[15, 16, 17, 18, 19].map((major) => [`PostgreSQL ${String(major)}`, POSTGRES_IMAGES[major] ?? "", major] as const),
  ["PostgreSQL 17 on Alpine", ALPINE_IMAGE, 17] as const,
];

/**
 * Makes a data directory's pg_hosts.conf (PostgreSQL 19) give, for the SNI of TLS, a key whose passphrase comes from
 * a command, which the server runs when it starts.
 */
const SNI_TRAP = `set -eu
cd "$1"
openssl req -x509 -newkey rsa:2048 -nodes -keyout server.key -out server.crt -days 2 -subj /CN=localhost 2>/dev/null
openssl req -x509 -newkey rsa:2048 -passout pass:secret -keyout sni.key -out sni.crt -days 2 -subj /CN=example.org \\
  2>/dev/null
chmod 600 server.key sni.key
echo "example.org sni.crt sni.key \\"\\" \\"sh -c 'id >/tmp/pwned-sni; echo secret'\\" off" >>pg_hosts.conf
printf '%s\\n' "ssl = on" "ssl_sni = on" >>postgresql.conf
`;

/**
 * Makes a data directory's server key encrypted, with TLS on and a passphrase command that leaves a trace, as a forged
 * backup could: the server runs the command when it starts.
 */
const PASSPHRASE_TRAP = `set -eu
cd "$1"
openssl req -x509 -newkey rsa:2048 -passout pass:secret -keyout server.key -out server.crt -days 2 -subj /CN=localhost \\
  2>/dev/null
chmod 600 server.key
printf '%s\\n' "ssl = on" "ssl_passphrase_command = 'sh -c \\"id >/tmp/pwned-passphrase; echo secret\\"'" \\
  >>postgresql.conf
`;

/** Starts a server on a data directory, without a port, reads its ssl_sni, and stops it. */
const START = `set -u
pg_ctl -D "$1" -l "$1/start.log" -o "-c listen_addresses= -c unix_socket_directories=/tmp" -w start >/dev/null ||
  { cat "$1/start.log"; exit 1; }
psql -X -At -h /tmp -d postgres -c "SHOW ssl_sni"
pg_ctl -D "$1" -m fast -w stop >/dev/null
`;

/** A member of a ustar archive: its header, then its content padded to a block. */
function tarMember(name: string, type: string, options: { data?: string; link?: string; mode?: number } = {}): Buffer {
  const data = Buffer.from(options.data ?? "");
  const header = Buffer.alloc(512);
  const field = (offset: number, length: number, value: string): void => {
    header.write(value, offset, length, "latin1");
  };
  const octal = (offset: number, length: number, value: number): void => {
    field(offset, length, `${value.toString(8).padStart(length - 1, "0")}\0`);
  };
  field(0, 100, name);
  octal(100, 8, options.mode ?? 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, data.length);
  octal(136, 12, 1_798_365_600);
  field(148, 8, "        ");
  field(156, 1, type);
  field(157, 100, options.link ?? "");
  field(257, 8, "ustar\u000000");
  const sum = header.reduce((total, byte) => total + byte, 0);
  field(148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

/**
 * A backup forged to write outside the folder it is extracted into, or to leave there what is neither a file nor a
 * folder: names with `..` or absolute, a write through a link it holds, a hard link to a file of the system, a link
 * for a configuration file, a FIFO, a setuid file.
 */
const FORGED_BACKUP = gzipSync(
  Buffer.concat([
    tarMember("PG_VERSION", "0", { data: "17\n" }),
    tarMember("../escaped-dotdot", "0", { data: "dotdot\n" }),
    tarMember("/tmp/escaped-absolute", "0", { data: "absolute\n" }),
    tarMember("linkdir", "2", { link: "/tmp/outside" }),
    tarMember("linkdir/escaped-through-link", "0", { data: "link\n" }),
    tarMember("hard", "1", { link: "/etc/passwd" }),
    tarMember("postgresql.auto.conf", "2", { link: "/etc/passwd" }),
    tarMember("fifo", "6"),
    tarMember("setuid", "0", { data: "#!/bin/sh\n", mode: 0o4755 }),
    Buffer.alloc(1024),
  ]),
);

describe.each(IMAGES)("the filter of command settings, %s", (_, image, major) => {
  let container: StartedTestContainer;
  let known: Set<string>;

  async function run(script: string, ...args: string[]): Promise<string> {
    const result = await container.exec(["sh", "-c", script, "sh", ...args], {
      user: "postgres",
      env: { LC_ALL: "C" },
    });
    if (result.exitCode !== 0) throw new Error(`${script} exited with ${String(result.exitCode)}:\n${result.output}`);
    return result.stdout;
  }

  /** What `postgres -C` reads, for each setting, in a data directory. */
  async function read(data: string, names: readonly string[]): Promise<Map<string, string>> {
    const output = await run(
      'data=$1; shift; for name do printf "%s=%s\\n" "$name" "$(postgres -D "$data" -C "$name")"; done',
      data,
      ...names,
    );
    return new Map(
      output
        .trimEnd()
        .split("\n")
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
  }

  beforeAll(async () => {
    container = await new GenericContainer(image)
      .withEntrypoint(["sleep", "infinity"])
      .withLabels(labels())
      .withCopyContentToContainer([{ content: SANITIZE_AWK, target: "/tmp/sanitize.awk", mode: 0o644 }])
      .start();
    await run(
      "initdb -D /tmp/clean -U postgres >/dev/null && cp -a /tmp/clean /tmp/forged && mkdir /tmp/forged/conf.d",
    );
    known = new Set((await run("postgres --describe-config | cut -f1")).trim().split("\n"));
  }, 300_000);

  afterAll(async () => {
    await container.stop();
  });

  it("disables every setting of a forged backup that runs a command or code, as postgres -C reads them", async () => {
    const conf = FORGED_CONF.filter(([name]) => known.has(name));
    const auto = FORGED_AUTO.filter(([name]) => known.has(name));
    const names = [...new Set([...conf, ...auto].map(([name]) => name)), "archive_cleanup_command"];
    await run(
      'printf "%s\\n" "$1" >>/tmp/forged/postgresql.conf && printf "%s\\n" "$2" >>/tmp/forged/postgresql.auto.conf && ' +
        'printf "%s" "$3" >/tmp/forged/conf.d/evil.conf',
      [...conf.map(([, line]) => line), INCLUDE].join("\n"),
      auto.map(([, line]) => line).join("\n"),
      CONF_D,
    );
    // The defaults that name the data directory (hba_file, ident_file) are read as if it were the forged one.
    const clean = new Map(
      [...(await read("/tmp/clean", names))].map(([name, value]) => [
        name,
        value.replaceAll("/tmp/clean", "/tmp/forged"),
      ]),
    );
    // The forged files work: PostgreSQL reads every forged value, the one of conf.d included.
    const forged = await read("/tmp/forged", names);
    for (const name of names) {
      expect(forged.get(name), `${name} forged`).not.toBe(clean.get(name));
    }
    await run(
      'for file in postgresql.conf postgresql.auto.conf; do awk -f /tmp/sanitize.awk "/tmp/forged/$file" ' +
        '>"/tmp/forged/$file.pitrus" && mv "/tmp/forged/$file.pitrus" "/tmp/forged/$file"; done',
    );
    // Filtered, PostgreSQL reads what a fresh data directory holds for each of them.
    const filtered = await read("/tmp/forged", names);
    for (const name of names) {
      expect(filtered.get(name), `${name} after the filter`).toBe(clean.get(name));
    }
  }, 300_000);

  it("keeps comments, ordinary settings and installed libraries, and disables what it cannot classify", async () => {
    const input = READ_ALONE.map(([, line]) => line).join("\n");
    const output = await run('printf "%s\\n" "$1" | awk -f /tmp/sanitize.awk', input);
    const lines = output.replace(/\n$/u, "").split("\n");
    expect(lines).toHaveLength(READ_ALONE.length);
    for (const [index, [expected, line]] of READ_ALONE.entries()) {
      expect(lines[index], JSON.stringify(line)).toBe(expected === "keep" ? line : `${PREFIX}${line}`);
    }
  });

  it("takes the libraries whose workers act outside out of shared_preload_libraries, and keeps the others", async () => {
    const cases = [
      [
        "shared_preload_libraries = 'pg_stat_statements, pg_cron,PG_NET'  # jobs",
        "shared_preload_libraries = 'pg_stat_statements'",
      ],
      ["shared_preload_libraries=pg_cron", "shared_preload_libraries = ''"],
      ["\tshared_preload_libraries 'pglogical,auto_explain'", "shared_preload_libraries = 'auto_explain'"],
      // Named with their suffix, as PostgreSQL loads them too.
      [
        "shared_preload_libraries = 'pglogical.so, Citus.so,pg_stat_statements, spock, pgactive, bdr, pgautofailover'",
        "shared_preload_libraries = 'pg_stat_statements'",
      ],
    ] as const;
    for (const [line, written] of cases) {
      const output = await run('printf "%s\\n" "$1" | awk -f /tmp/sanitize.awk', line);
      const [disabled, kept] = output.replace(/\n$/u, "").split("\n");
      expect(disabled).toBe(`${PREFIX}${line}`);
      expect(kept?.startsWith(`${written}  # `), kept).toBe(true);
      // PostgreSQL reads the list without them.
      await run(
        'rm -rf /tmp/libraries && cp -a /tmp/clean /tmp/libraries && printf "%s\\n" "$1" >>/tmp/libraries/postgresql.conf',
        output,
      );
      const read = await run("postgres -D /tmp/libraries -C shared_preload_libraries");
      expect(read.trim()).toBe(written.slice(written.indexOf("'") + 1, -1));
    }
    // A pg_cron that knows cron.launch_active_jobs stays: the setting keeps its jobs from starting.
    const kept = await run(
      'printf "%s\\n" "$1" | awk -v cron=keep -f /tmp/sanitize.awk',
      "shared_preload_libraries = 'pg_cron, pg_net'",
    );
    expect(kept.split("\n")[1]?.startsWith("shared_preload_libraries = 'pg_cron'  # ")).toBe(true);
  });

  it.runIf(major >= 16)(
    "lets the tasks authenticate with md5 or SCRAM, and never send a password in clear",
    async () => {
      await run(
        "initdb -D /tmp/auth -U postgres >/dev/null && printf '%s\\n' 'local all all trust' " +
          "'host all md5user 127.0.0.1/32 md5' 'host all scramuser 127.0.0.1/32 scram-sha-256' " +
          "'host all clear 127.0.0.1/32 password' " +
          "'host all ldapuser 127.0.0.1/32 ldap ldapserver=127.0.0.1 ldapprefix=cn= ldapsuffix=.test' " +
          ">/tmp/auth/pg_hba.conf && pg_ctl -D /tmp/auth -l /tmp/auth.log " +
          '-o "-c listen_addresses=127.0.0.1 -c port=5440 -c unix_socket_directories=/tmp" -w start >/dev/null && ' +
          'psql -X -q -h /tmp -p 5440 -U postgres -c "SET password_encryption = md5" ' +
          '-c "CREATE ROLE md5user LOGIN PASSWORD \'secret\'" -c "RESET password_encryption" ' +
          "-c \"CREATE ROLE scramuser LOGIN PASSWORD 'secret'\" -c \"CREATE ROLE clear LOGIN PASSWORD 'secret'\" " +
          '-c "CREATE ROLE ldapuser LOGIN"',
      );
      const connect = (role: string): Promise<string> =>
        run(
          'PGREQUIREAUTH="$1" PGPASSWORD=secret psql -X -At -h 127.0.0.1 -p 5440 -U "$2" -d postgres ' +
            '-c "SELECT current_user" 2>&1 || true',
          REQUIRE_AUTH,
          role,
        );
      try {
        // PostgreSQL 19 warns that md5 is deprecated, and lets the session through.
        for (const role of ["md5user", "scramuser"]) {
          expect((await connect(role)).trim().split("\n").at(-1), role).toBe(role);
        }
        for (const role of ["clear", "ldapuser"]) {
          expect(await connect(role), role).toContain("server requested a cleartext password");
        }
      } finally {
        await run("pg_ctl -D /tmp/auth -m immediate -w stop >/dev/null");
      }
    },
    300_000,
  );

  it.runIf(major >= 19)(
    "starts a forged data directory without running the command of its pg_hosts.conf",
    async () => {
      await run("cp -a /tmp/clean /tmp/sni-trap && cp -a /tmp/clean /tmp/sni-neutralized");
      await run(SNI_TRAP, "/tmp/sni-trap");
      await run(SNI_TRAP, "/tmp/sni-neutralized");
      // The trap works: the server runs the command when it starts.
      expect(await run(START, "/tmp/sni-trap")).toBe("on\n");
      expect(await run("cat /tmp/pwned-sni")).toContain("uid=");
      await run("rm /tmp/pwned-sni");
      // Neutralized as a restore does it, the server starts without running it, the SNI off.
      await run(`${NEUTRALIZE_FUNCTION}pitrus_neutralize "$1" "$2" /tmp/sanitize.awk`, "/tmp/sni-neutralized", "19");
      expect(await run(START, "/tmp/sni-neutralized")).toBe("off\n");
      expect(await run("test ! -e /tmp/pwned-sni && echo none")).toBe("none\n");
      expect(
        await run("grep -c -v '^# Disabled by Pitrus at restore: ' /tmp/sni-neutralized/pg_hosts.conf || true"),
      ).toBe("0\n");
    },
    300_000,
  );

  it("disables the commands that give a secret, and names them for the restore summary", async () => {
    await run(
      "cp -a /tmp/clean /tmp/secrets && printf '%s\\n' \"$1\" >>/tmp/secrets/postgresql.conf",
      "SSL_Passphrase_Command = 'cat /run/secrets/key-passphrase'",
    );
    const neutralize = `${NEUTRALIZE_FUNCTION}pitrus_neutralize "$1" "$2" /tmp/sanitize.awk`;
    expect(await run(neutralize, "/tmp/secrets", String(major))).toContain(
      "Disabled in the backup's configuration files: ssl_passphrase_command.",
    );
    const read = (): Promise<string> => run('postgres -D "$1" -C pitrus.disabled_secret_commands', "/tmp/secrets");
    expect(await read()).toBe("ssl_passphrase_command\n");
    // Restored again, from a backup of the copy: the setting the restore wrote gives way to the new restore's.
    expect(await run(neutralize, "/tmp/secrets", String(major))).not.toContain("Disabled in");
    expect(await read()).toBe("\n");
  }, 300_000);

  // The Alpine image has no openssl to make the key with.
  it.runIf(image !== ALPINE_IMAGE)(
    "starts a forged data directory without running its passphrase command",
    async () => {
      await run("cp -a /tmp/clean /tmp/passphrase-trap && cp -a /tmp/clean /tmp/passphrase-neutralized");
      await run(PASSPHRASE_TRAP, "/tmp/passphrase-trap");
      await run(PASSPHRASE_TRAP, "/tmp/passphrase-neutralized");
      // The trap works: the server runs the command when it starts, and reads the key with its answer.
      await run(START, "/tmp/passphrase-trap");
      expect(await run("cat /tmp/pwned-passphrase")).toContain("uid=");
      await run("rm /tmp/pwned-passphrase");
      // Neutralized as a restore does it, the command never runs: the server cannot read the key, and does not start.
      await run(
        `${NEUTRALIZE_FUNCTION}pitrus_neutralize "$1" "$2" /tmp/sanitize.awk`,
        "/tmp/passphrase-neutralized",
        String(major),
      );
      const started = await container.exec(["sh", "-c", START, "start", "/tmp/passphrase-neutralized"], {
        user: "postgres",
      });
      expect(started.exitCode).not.toBe(0);
      expect(await run("test ! -e /tmp/pwned-passphrase && echo none")).toBe("none\n");
    },
    300_000,
  );

  it("extracts a forged backup within its folder, and refuses what is neither a file nor a folder", async () => {
    await container.copyContentToContainer([{ content: FORGED_BACKUP, target: "/tmp/forged.tar.gz", mode: 0o644 }]);
    await run("mkdir -p /tmp/outside /tmp/extracted");
    const result = await container.exec(
      [
        "sh",
        "-c",
        `fail() {
  echo "$1" >&2
  exit 1
}
${CHECK_FILES_FUNCTION}tar --no-same-owner --no-same-permissions -xzf /tmp/forged.tar.gz -C /tmp/extracted 2>/dev/null
pitrus_check_files /tmp/extracted`,
      ],
      { user: "postgres" },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/^Refused: the backup holds \S+, which is neither a file nor a folder\.\n$/u);
    // Nothing was written outside the folder, and the members the check refuses are there to refuse.
    expect(await run("find / -xdev -name 'escaped-*' ! -path '/tmp/extracted/*' 2>/dev/null || true")).toBe("");
    expect(await run("find /tmp/extracted ! -type f ! -type d | sort")).toMatch(/fifo/u);
    // A backup of files and folders only passes, its setuid bit removed.
    await run(
      "rm -rf /tmp/extracted/* && mkdir /tmp/extracted/base && printf x >/tmp/extracted/base/f && chmod 4755 /tmp/extracted/base/f",
    );
    await run(`fail() { echo "$1" >&2; exit 1; }\n${CHECK_FILES_FUNCTION}pitrus_check_files /tmp/extracted`);
    expect(await run("find /tmp/extracted -perm -4000")).toBe("");
  }, 300_000);

  it("refuses a backup that holds a tablespace, with a message that says so", async () => {
    await run(
      "rm -rf /tmp/tablespace && mkdir -p /tmp/tablespace/pg_tblspc && ln -s /tmp/outside /tmp/tablespace/pg_tblspc/16400",
    );
    const result = await container.exec(
      ["sh", "-c", `fail() { echo "$1" >&2; exit 1; }\n${CHECK_FILES_FUNCTION}pitrus_check_files /tmp/tablespace`],
      { user: "postgres" },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("Refused: the backup holds a tablespace, which Pitrus does not support.\n");
  });
});
