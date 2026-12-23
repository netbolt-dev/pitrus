// The shell scripts of the engine's tasks (docs/adr/0013-postgresql-engine.md). They are constant: every value
// reaches them through the task's variables, never by being written into the script, so that nothing a database or a
// person names can change what a script does, and no password shows in a script or on a command line. They run with
// `sh`: dash on Debian images, BusyBox on Alpine ones, so they keep to POSIX.

import { GIVEN_BACK } from "./startup.js";

/**
 * Keeps a script as written, like String.raw, except that `\${` gives `${`: shell parameter expansions are written
 * `\${name}` so that the template does not take them for its own.
 */
/** A script written in a template: `\\${` keeps a variable of the shell, `${...}` puts in a value. */
export function sh(strings: TemplateStringsArray, ...values: readonly string[]): string {
  return strings.raw.reduce((script, raw, index) => script + raw.replaceAll("\\${", "${") + (values[index] ?? ""), "");
}

/**
 * For a restored database, which comes from backups Pitrus did not write: its catalog or its files may keep settings
 * per role or per database that load code (session_preload_libraries, local_preload_libraries, dynamic_library_path),
 * a search_path that puts other functions before those of pg_catalog, and login triggers (PostgreSQL 17 and later).
 * What the client sends at connection prevails over all of them, and is applied before them: every connection of the
 * task sends PGOPTIONS, and the task's statements name pg_catalog's functions in full. PostgreSQL 15 and 16 do not have
 * event_triggers, and refuse it before they run anything: the setting is left out only when the server says it does
 * not know it, and a connection without it confirms a server older than 17, which has no login triggers.
 */
export const GUARD_OPTIONS = sh`PITRUS_GUARD="-c search_path=pg_catalog,pg_temp -c session_preload_libraries= -c local_preload_libraries= -c dynamic_library_path=\$libdir -c row_security=off"
`;
const GUARD_FUNCTION = sh`${GUARD_OPTIONS}pitrus_guard_session() {
  PGOPTIONS="$PITRUS_GUARD -c event_triggers=off"
  export PGOPTIONS
  if ! error=$(PGDATABASE=template1 psql -X -q -At -c "SELECT 1" 2>&1 >/dev/null); then
    case $error in
      *'unrecognized configuration parameter "event_triggers"'*)
        PGOPTIONS=$PITRUS_GUARD
        number=$(PGDATABASE=template1 psql -X -q -At -c "SHOW server_version_num") || return 1
        if [ "$number" -ge 170000 ]; then
          echo "$error" >&2
          return 1
        fi
        ;;
      *)
        echo "$error" >&2
        return 1
        ;;
    esac
  fi
}
`;

/**
 * An SQL expression that writes a name on one line: a backslash, a tab, a line feed and a carriage return become
 * `\\`, `\t`, `\n` and `\r`. Characters by their codes, so that no setting of the database changes the literals.
 */
function escaped(name: string): string {
  const slash = "pg_catalog.chr(92)";
  let expression = `pg_catalog.replace(${name}::pg_catalog.text, ${slash}, ${slash} || ${slash})`;
  for (const [code, letter] of [
    [9, "t"],
    [10, "n"],
    [13, "r"],
  ] as const) {
    expression = `pg_catalog.replace(${expression}, pg_catalog.chr(${String(code)}), ${slash} || '${letter}')`;
  }
  return expression;
}

/** Shared by the scripts that reach a database through the network, with libpq's variables (PGHOST, PGUSER...). */
/** What the tasks let libpq authenticate with: anything but a password in clear (`PGREQUIREAUTH`). */
export const REQUIRE_AUTH = "!password";

const NETWORK_PRELUDE = sh`set -eu
export LC_ALL=C TZ=UTC PGCONNECT_TIMEOUT=10 PGAPPNAME=pitrus
# No password in clear: a rule of a restored database's pg_hba.conf (password, ldap, radius, pam) would otherwise
# receive it. SCRAM, md5 and trust stay. libpq 16 and later read this; earlier ones leave it.
export PGREQUIREAUTH='${REQUIRE_AUTH}'

# Waits until the database accepts connections, for at most PITRUS_WAIT_SECONDS seconds. The database postgres is
# named: without a name, libpq asks for the account's own database, which may not exist or which the access rule
# rejects, and the database would log a failed connection at each call.
pitrus_wait_ready() {
  waited=0
  until pg_isready -q -t 5 -d postgres >/dev/null 2>&1; do
    if [ "$waited" -ge "\${PITRUS_WAIT_SECONDS:-300}" ]; then
      echo "The database at $PGHOST does not answer." >&2
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
}

${GUARD_FUNCTION}

# Prints a database to connect to: postgres, or template1 where postgres was dropped.
pitrus_database() {
  if PGDATABASE=postgres psql -X -q -At -c "SELECT 1" >/dev/null 2>&1; then
    echo postgres
  else
    PGDATABASE=template1 psql -X -q -At -c "SELECT 1" >/dev/null
    echo template1
  fi
}
`;

/**
 * Activation, with the main account: creates the replication account, or makes an existing one a replication account
 * with only that right (no attribute but LOGIN and REPLICATION, no membership of another role, no setting, no limit;
 * one that owns objects or holds privileges is refused), sets its password from its SCRAM verifier, and creates the
 * slot so that the database holds its log from now on. Each statement first checks what is done.
 */
export const CREATE_REPLICATION_ACCOUNT = sh`${NETWORK_PRELUDE}
pitrus_wait_ready
database=$(pitrus_database)
PGDATABASE=$database psql -X -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
\getenv role PITRUS_ROLE
\getenv verifier PITRUS_ROLE_VERIFIER
\getenv slot PITRUS_SLOT
-- The statement that sets the password carries its verifier: no log of this session writes a statement, even one
-- that fails or one picked by sampling, no debugging output prints it, pg_stat_activity and pg_stat_statements do
-- not keep it, nor do auto_explain and pgaudit when they are loaded (a setting of an extension not loaded is kept
-- aside, and changes nothing).
SET log_statement = 'none';
SET log_min_error_statement = panic;
SET log_min_duration_statement = -1;
SET log_min_duration_sample = -1;
SET log_transaction_sample_rate = 0;
SET debug_print_parse = off;
SET debug_print_rewritten = off;
SET debug_print_plan = off;
SET track_activities = off;
SET pg_stat_statements.track = 'none';
SET pg_stat_statements.track_utility = off;
SET auto_explain.log_min_duration = -1;
SET pgaudit.log = 'none';
SELECT format('CREATE ROLE %I', :'role') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role')
\gexec
-- An existing role that owns something or holds privileges of its own would keep them: it is refused.
SELECT format('DO $$BEGIN RAISE EXCEPTION ''%%'', %L; END$$',
              format('The role %s owns objects or holds privileges of its own (%s): reassign or drop them '
                     '(REASSIGN OWNED, DROP OWNED in each database), or give Pitrus another role.',
                     :'role', count(*) || ' of them'))
FROM pg_shdepend
WHERE refclassid = 'pg_authid'::regclass AND refobjid = (SELECT oid FROM pg_roles WHERE rolname = :'role')
HAVING count(*) > 0
\gexec
SELECT format('ALTER ROLE %I WITH LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS '
              'CONNECTION LIMIT -1 VALID UNTIL %L PASSWORD %L', :'role', 'infinity', :'verifier')
\gexec
-- Its settings, everywhere.
SELECT format('ALTER ROLE %I RESET ALL', :'role')
\gexec
SELECT format('ALTER ROLE %I IN DATABASE %I RESET ALL', :'role', d.datname)
FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
WHERE s.setrole = (SELECT oid FROM pg_roles WHERE rolname = :'role')
\gexec
-- An existing role keeps no right it holds through other roles.
SELECT format('REVOKE %I FROM %I GRANTED BY %I', g.rolname, :'role', b.rolname)
FROM pg_auth_members m
JOIN pg_roles g ON g.oid = m.roleid
JOIN pg_roles b ON b.oid = m.grantor
WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = :'role')
\gexec
SELECT format('DO $$BEGIN RAISE EXCEPTION ''%%'', %L; END$$', format('The role %s is still a member of %s.', :'role', g.rolname))
FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = :'role')
LIMIT 1
\gexec
SELECT pg_create_physical_replication_slot(:'slot', true)
WHERE NOT EXISTS (SELECT FROM pg_replication_slots WHERE slot_name = :'slot');
SQL
echo "The replication account $PITRUS_ROLE and the slot $PITRUS_SLOT are in place."
`;

/**
 * Activation, with the replication account: checks that it opens a replication connection, and reads the server's
 * clock and log position in the database postgres, as the capture does.
 */
export const CHECK_REPLICATION = sh`${NETWORK_PRELUDE}
pitrus_wait_ready
psql -X -q -At -d "replication=true" -c "IDENTIFY_SYSTEM" >/dev/null
# The readings of the capture, in a walsender of the database postgres, as the capture opens it.
if ! error=$(psql -X -q -At -d "dbname=postgres replication=database" -c "SELECT pg_catalog.clock_timestamp()" \
  -c "SELECT pg_catalog.pg_current_wal_insert_lsn()" 2>&1 >/dev/null); then
  case $error in
    *'database "postgres" does not exist'*)
      echo "The capture reads the time of the server through the database postgres, which does not exist: create it again (CREATE DATABASE postgres)." >&2
      ;;
    *) echo "$error" >&2 ;;
  esac
  exit 1
fi
# The capture holds two places of max_wal_senders: pg_receivewal, and the session of its readings.
free=$(psql -X -q -At -d "dbname=postgres replication=database" \
  -c "SELECT pg_catalog.current_setting('max_wal_senders')::pg_catalog.int4 - pg_catalog.count(*)::pg_catalog.int4
      FROM pg_catalog.pg_stat_activity WHERE backend_type = 'walsender' AND usename IS DISTINCT FROM current_user")
if [ "$free" -lt 2 ]; then
  echo "The capture needs two replication connections (max_wal_senders), and $free is free: raise max_wal_senders." >&2
  exit 1
fi
echo "The replication account $PGUSER opens a replication connection, and reads the server's clock."
`;

/**
 * Reads each setting of PITRUS_SETTINGS (lines `name=value`) in the running database, through a guarded session: the
 * settings of the guard (search_path, the preloaded libraries, event_triggers) read as the guard sets them. A setting
 * is in effect when it has the value and something sets it: a setting at its default, which nothing sets
 * (`pg_settings.source` is `default`), is not, even with the same value, so that a check after its removal answers no.
 * Exits with 0 when all are in effect, 1 when one is not, 2 when the database cannot be read.
 */
export const CHECK_SETTINGS = sh`${NETWORK_PRELUDE}
pitrus_wait_ready || exit 2
# Guarded, should it read a restored database: the settings the guard overrides read as the guard's.
pitrus_guard_session || exit 2
database=$(pitrus_database) || exit 2
status=0
while IFS= read -r line; do
  [ -n "$line" ] || continue
  name=\${line%%=*}
  expected=\${line#*=}
  PITRUS_NAME=$name
  export PITRUS_NAME
  # Whether something sets it, then its value, on one line.
  reading=$(PGDATABASE=$database psql -X -q -At -v ON_ERROR_STOP=1 <<'SQL'
\getenv name PITRUS_NAME
SELECT CASE WHEN coalesce((SELECT s.source FROM pg_catalog.pg_settings s WHERE s.name = :'name'), 'default') = 'default'
         THEN 'default' ELSE 'set' END
       || ' ' || coalesce(pg_catalog.current_setting(:'name', true), '');
SQL
  ) || exit 2
  origin=\${reading%% *}
  actual=\${reading#* }
  if [ "$origin" = default ]; then
    echo "$name is not in effect: nothing sets it, and it keeps its default, $actual."
    status=1
  elif [ "$actual" = "$expected" ]; then
    echo "$name is in effect."
  else
    echo "$name is not in effect: $actual instead of $expected."
    status=1
  fi
done <<EOF
$PITRUS_SETTINGS
EOF
exit "$status"
`;

/**
 * Reads the version the running database reports, and exits with 0 when it is of the family PITRUS_FAMILY names, 1
 * when it is of another, 2 when the database cannot be read. The family of a release is its major version
 * (`server_version_num`), that of a pre-release its own name (`server_version`), as the engine's `familyOf` sets it.
 */
export const CHECK_VERSION = sh`${NETWORK_PRELUDE}
pitrus_wait_ready || exit 2
database=$(pitrus_database) || exit 2
reading=$(PGDATABASE=$database psql -X -q -At -v ON_ERROR_STOP=1 -c "SELECT pg_catalog.current_setting('server_version_num') || ' ' || pg_catalog.current_setting('server_version')") || exit 2
number=\${reading%% *}
named=\${reading#* }
named=\${named%% *}
case $named in
  *beta* | *rc* | *devel*) running=$named ;;
  *) running=$((number / 10000)) ;;
esac
if [ "$running" = "$PITRUS_FAMILY" ]; then
  echo "The database runs PostgreSQL $named, of the family $PITRUS_FAMILY."
  exit 0
fi
echo "The database runs PostgreSQL $named, not a version of the family $PITRUS_FAMILY."
exit 1
`;

/**
 * Exits with 1 when the setting PITRUS_SETTING, one that runs a command to give a secret, is set in a configuration
 * file of the database (postgresql.conf, an included file, or postgresql.auto.conf), which a restore neutralizes: a
 * restored copy would start without it. 0 when it is not, or not set at all; 2 when the database cannot be read. Its
 * value is never printed.
 */
export const SECRET_COMMAND_IN_FILE = sh`${NETWORK_PRELUDE}
pitrus_wait_ready || exit 2
database=$(pitrus_database) || exit 2
PITRUS_NAME=$PITRUS_SETTING
export PITRUS_NAME
origin=$(PGDATABASE=$database psql -X -q -At -v ON_ERROR_STOP=1 <<'SQL'
\getenv name PITRUS_NAME
SELECT coalesce((SELECT s.source FROM pg_catalog.pg_settings s
                 WHERE s.name = :'name' AND coalesce(s.setting, '') <> ''), 'unset');
SQL
) || exit 2
if [ "$origin" = "configuration file" ]; then
  echo "$PITRUS_SETTING is set in a configuration file: a restored copy would start without it."
  exit 1
fi
echo "$PITRUS_SETTING is not set in a configuration file."
`;

/** Waits until the database answers. */
export const WAIT_UNTIL_READY = sh`${NETWORK_PRELUDE}
pitrus_wait_ready
echo "The database at $PGHOST answers."
`;

/** The most tables a restore summary lists: the largest, by their rows; the others are counted on one line. */
export const SUMMARY_TABLE_LINES = 1000;

/** The most subscriptions a restore summary lists, by database and name; the others are counted on one line. */
export const SUMMARY_SUBSCRIPTION_LINES = 100;

/**
 * Prints, first, `pitrus-summary-start<TAB>1`: a summary read without it was cut at its start, and says so. Then, for
 * every database that accepts connections, one line per table with its rows,
 * `pitrus-summary<TAB>database<TAB>schema<TAB>table<TAB>rows`, the largest first and no more than
 * `SUMMARY_TABLE_LINES` of them, then `pitrus-more-tables<TAB>count` for the others, and one line per subscription,
 * kept but stopped, `pitrus-subscription<TAB>database<TAB>subscription<TAB>how to start it`, no more than
 * `SUMMARY_SUBSCRIPTION_LINES` of them, then `pitrus-more-subscriptions<TAB>count` for the others. A table not counted
 * ranks with the empty ones. Ordinary tables of the heap are counted, partitions one by one and a parent without its children; a foreign table, or one of another access
 * method, is listed with an empty count, since reading it would run code the restored database chose. Last, so that
 * the end of the logs always holds them: one line per setting the restore keeps off for good,
 * `pitrus-kept-off<TAB>setting<TAB>value<TAB>what it keeps off`, one line per command that gives a secret the restore
 * disabled in the backup's files, `pitrus-secret-command<TAB>setting<TAB>what to do`, without its value, which may
 * hold the secret, and one line per variable of the original's environment its copy was started without,
 * `pitrus-left-out-variable<TAB>name<TAB>what to do`, without its value either. Then, at the very end,
 * `pitrus-summary-end<TAB>1`: a summary read without it lost its end. The output stays far under the lines a platform
 * gives of a job's logs. In names and values, a backslash, a tab, a line feed and a carriage return are
 * written `\\`, `\t`, `\n` and `\r`, so that a name never makes a line of its own.
 */
export const RESTORE_SUMMARY = sh`${NETWORK_PRELUDE}
pitrus_wait_ready
pitrus_guard_session
database=$(pitrus_database)
tab=$(printf '\t')
# The first line: a summary read without it lost its start.
printf 'pitrus-summary-start\t1\n'
# The tables of every database, the largest first, the others counted; then the subscriptions, the others counted too.
# A failure of a database's psql or awk, or of the sort, reaches the last awk as a line of its own, which makes it
# fail: the shell has no pipefail.
{
PGDATABASE=$database psql -X -q -At -v ON_ERROR_STOP=1 \
  -c "SELECT datname FROM pg_catalog.pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname" |
while IFS= read -r name; do
  [ -n "$name" ] || continue
  # The tables, then each heap table's rows, one empty line per row, read by COPY: no aggregate, no function of the
  # catalog, no access method or wrapper but the heap's. They go through a pipe, into no file; a failure of psql
  # reaches awk as a line of its own, which makes it fail.
  {
    PGDATABASE=$name psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 <<'SQL' || echo pitrus-failed
SELECT 'pitrus-table', c.oid,
  ${escaped("pg_catalog.current_database()")},
  ${escaped("n.nspname")},
  ${escaped("c.relname")},
  c.relkind = 'r' AND c.relam = (SELECT a.oid FROM pg_catalog.pg_am a WHERE a.amname = 'heap')
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'f') AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\_%'
ORDER BY n.nspname, c.relname;
SELECT 'pitrus-subscription', ${escaped("pg_catalog.current_database()")}, ${escaped("s.subname")}
FROM pg_catalog.pg_subscription s
WHERE s.subdbid = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
ORDER BY s.subname;
SELECT pg_catalog.format('SELECT %L, %s', 'pitrus-rows', c.oid),
  pg_catalog.format('COPY (SELECT FROM ONLY %s) TO STDOUT', c.oid::pg_catalog.regclass)
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND c.relam = (SELECT a.oid FROM pg_catalog.pg_am a WHERE a.amname = 'heap')
  AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\_%'
\gexec
SQL
  } | awk -F "$tab" '
    $0 == "pitrus-failed" { failed = 1; next }
    $1 == "pitrus-table" {
      n++; oid[n] = $2; line[n] = "pitrus-summary\t" $3 "\t" $4 "\t" $5; counted[$2] = $6 == "t"; next
    }
    $1 == "pitrus-subscription" { subscription[++m] = $2 "\t" $3; next }
    $1 == "pitrus-rows" { current = $2; count[current] = 0; next }
    $0 == "" { count[current]++ }
    END {
      if (failed) { print "pitrus-failed"; exit }
      for (i = 1; i <= n; i++) print line[i] "\t" (counted[oid[i]] ? count[oid[i]] + 0 : "")
      for (i = 1; i <= m; i++) {
        printf "pitrus-subscription\t%s\t%s%s%s\n", subscription[i],
          "kept but stopped (max_logical_replication_workers = 0): its slot is the original" sprintf("%c", 39) "s. ",
          "To start it here, ALTER SUBSCRIPTION ... DISABLE, then SET (slot_name = NONE), give it a slot of its own, ",
          "and set max_logical_replication_workers again."
      }
    }
  ' || echo pitrus-failed
done
} | { LC_ALL=C sort -t "$tab" -k5,5nr -k2,2 -k3,3 -k4,4 || echo pitrus-failed; } | awk -F "$tab" \
  -v limit=${String(SUMMARY_TABLE_LINES)} -v subscriptions=${String(SUMMARY_SUBSCRIPTION_LINES)} '
  $0 == "pitrus-failed" { failed = 1; next }
  $1 == "pitrus-summary" { if (++tables <= limit) print; next }
  $1 == "pitrus-subscription" { if (++m <= subscriptions) subscription[m] = $0; next }
  END {
    if (failed) exit 1
    if (tables > limit) printf "pitrus-more-tables\t%d\n", tables - limit
    for (i = 1; i <= m && i <= subscriptions; i++) print subscription[i]
    if (m > subscriptions) printf "pitrus-more-subscriptions\t%d\n", m - subscriptions
  }
' || exit 1
# What the restore keeps off for good, as the restored database now reads it.
PGDATABASE=$database psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'pitrus-kept-off', s.name, ${escaped("coalesce(pg_catalog.current_setting(s.name, true), '')")}, s.what
FROM (VALUES
  (1, 'archive_mode', 'no archiving: the copy never writes into the original''s archive'),
  (2, 'max_logical_replication_workers', 'subscriptions kept but stopped'),
  (3, 'synchronous_standby_names', 'no synchronous standby waited for'),
  (4, 'cron.launch_active_jobs', 'no job of pg_cron started (pg_cron before 1.6 is not loaded)'),
  (5, 'timescaledb.max_background_workers', 'no job of TimescaleDB started'),
  (6, 'shared_preload_libraries', 'pg_net, pglogical, citus, spock, pgactive, bdr and pgautofailover are not loaded, nor pg_cron when given as a start-up argument')
) AS s(rank, name, what)
ORDER BY s.rank;
SELECT 'pitrus-secret-command', s.name,
  'disabled in the configuration files of the backup, since a backup never makes a command run. ' ||
  'If the copy needs it to start or to read its data, set it in the start-up arguments of the original database: ' ||
  'the copy keeps it from there.'
FROM (VALUES (1, 'ssl_passphrase_command'), (2, 'pgsodium.getkey_script')) AS s(rank, name)
WHERE s.name = ANY (pg_catalog.string_to_array(
  coalesce(pg_catalog.current_setting('pitrus.disabled_secret_commands', true), ''), ','))
ORDER BY s.rank;
SELECT 'pitrus-left-out-variable', v.name,
  'left out of the environment of the copy, since it makes its processes load or run code from a file, which may ' ||
  'be one the restore brought back. If the copy needs it, set it again on the copy.'
FROM pg_catalog.unnest(pg_catalog.string_to_array(
  coalesce(pg_catalog.current_setting('pitrus.left_out_variables', true), ''), ',')) AS v(name)
WHERE v.name ~ '^[A-Za-z_][A-Za-z0-9_]*$'
SQL
# The last line: a summary read without it lost its end.
printf 'pitrus-summary-end\t1\n'
`;

/**
 * Tells the pg_dump and psql of a release that lets a dump carry meta-commands of psql, through a name or a superuser
 * of the restored database (CVE-2025-8714, CVE-2025-8715, fixed in 15.14, 16.10, 17.6 and 18.0): the copy back would
 * run them with the original's password at hand. `pitrus_read_dump` reads the release into dump_release and, when it is
 * refused, what it takes into dump_needed, empty otherwise: the check of a copy back reports it, and the copy itself
 * refuses it with `pitrus_check_dump`. A release it cannot read is refused too.
 */
export const DUMP_CHECK = sh`pitrus_read_dump() {
  dump_says=$(pg_dump --version) || dump_says=
  dump_release=$(printf '%s\n' "$dump_says" | sed -n 's/^pg_dump (PostgreSQL) \([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')
  dump_minor=\${dump_release#*.}
  dump_needed=
  case \${dump_release%%.*} in
    15) [ "$dump_minor" -ge 14 ] || dump_needed=15.14 ;;
    16) [ "$dump_minor" -ge 10 ] || dump_needed=16.10 ;;
    17) [ "$dump_minor" -ge 6 ] || dump_needed=17.6 ;;
    '' | [0-9] | 1[0-4])
      dump_release="\${dump_says#pg_dump (PostgreSQL) }"
      dump_needed="15.14, 16.10, 17.6"
      ;;
  esac
}
pitrus_check_dump() {
  pitrus_read_dump
  if [ -n "$dump_needed" ]; then
    echo "Refused: $dump_says lets a dump run commands of psql (CVE-2025-8714, CVE-2025-8715); update the database's image to 15.14, 16.10, 17.6 or later before copying back." >&2
    exit 1
  fi
}
`;

/**
 * Disables, in a configuration file of the data directory, every line that sets a setting that runs a command or
 * code, loads a library from a path, points the server at other files, or steers a recovery, and every include
 * directive: the line is kept as a comment. A list of libraries stays only when it names installed libraries alone,
 * written with letters, digits, `_`, `.`, `-`, commas and spaces; anything else (a path, a quote, an escape that
 * PostgreSQL would decode) disables it. A line the filter cannot read as PostgreSQL does, a setting's name after the
 * blanks PostgreSQL skips (spaces, tabs, carriage returns), is disabled too: what a careful reader cannot classify is
 * not left. The commands that give a secret, `ssl_passphrase_command` and `pgsodium.getkey_script`, are disabled as
 * well, since a backup never makes a command run; with `-v report=<file>`, their names are appended to that file, for
 * the restore summary. The original's start-up keeps them (ADR 0021).
 */
export const SANITIZE_AWK = sh`BEGIN {
  split("archive_command archive_cleanup_command archive_library archive_mode recovery_end_command restore_command " \
        "ssl_passphrase_command pgsodium.getkey_script " \
        "dynamic_library_path extension_control_path extension_destdir jit_provider " \
        "hba_file ident_file hosts_file data_directory config_file external_pid_file log_directory log_filename " \
        "primary_conninfo primary_slot_name promote_trigger_file standby_mode recovery_min_apply_delay " \
        "include include_dir include_if_exists " \
        "plperl.on_init plperl.on_plperl_init plperl.on_plperlu_init pltcl.start_proc pltclu.start_proc " \
        "plv8.start_proc", names, " ")
  for (i in names) disabled[names[i]] = 1
  secret["ssl_passphrase_command"] = 1
  secret["pgsodium.getkey_script"] = 1
  split("shared_preload_libraries session_preload_libraries local_preload_libraries oauth_validator_libraries " \
        "output_plugin_libraries", names, " ")
  for (i in names) libraries[names[i]] = 1
  # Known libraries whose background workers act outside the database, with no setting that stops them: they would
  # send the original's requests, streams or distributed transactions from the restored copy. They leave
  # shared_preload_libraries, and so does pg_cron unless its library knows cron.launch_active_jobs (cron=keep).
  split("pg_net pglogical citus spock pgactive bdr pgautofailover", names, " ")
  for (i in names) outbound[names[i]] = 1
  if (cron != "keep") outbound["pg_cron"] = 1
}
function disable(line) {
  print "# Disabled by Pitrus at restore: " line
}
{
  line = $0
  rest = line
  sub(/^[ \t\r]+/, "", rest)
  # A blank line or a comment, as PostgreSQL reads them.
  if (rest == "" || substr(rest, 1, 1) == "#") {
    print line
    next
  }
  # A setting: a name of ASCII letters, digits, _ and $, maybe qualified by an extension's name.
  if (!match(rest, /^[A-Za-z_][A-Za-z0-9_$]*(\.[A-Za-z_][A-Za-z0-9_$]*)?/)) {
    disable(line)
    next
  }
  name = tolower(substr(rest, 1, RLENGTH))
  value = substr(rest, RLENGTH + 1)
  if ((name in disabled) || name ~ /^recovery_target/) {
    disable(line)
    if ((name in secret) && report != "") print name >>report
    next
  }
  if (name in libraries) {
    # Only bare names of installed libraries: an optional =, a quoted or plain list, an optional comment.
    if (value !~ /^[ \t\r]*=?[ \t\r]*('[A-Za-z0-9_., -]*'|[A-Za-z0-9_.-]+)[ \t\r]*(#.*)?$/) {
      disable(line)
      next
    }
    if (name == "shared_preload_libraries") {
      list = value
      sub(/^[ \t\r]*=?[ \t\r]*/, "", list)
      sub(/[ \t\r]*(#.*)?$/, "", list)
      gsub(/'/, "", list)
      count = split(list, items, ",")
      kept = ""
      removed = 0
      for (i = 1; i <= count; i++) {
        item = items[i]
        gsub(/^[ ]+|[ ]+$/, "", item)
        # PostgreSQL loads pglogical.so as pglogical.
        library = tolower(item)
        sub(/\.so$/, "", library)
        if (library in outbound) {
          removed = 1
        } else if (item != "") {
          kept = kept == "" ? item : kept ", " item
        }
      }
      if (removed) {
        disable(line)
        print "shared_preload_libraries = '" kept "'  # Written by Pitrus at restore, without the outbound libraries."
        next
      }
    }
  }
  # A byte that is neither printable ASCII nor a blank is not something a setting of PostgreSQL needs.
  if (line ~ /[^ -~\t\r]/) {
    disable(line)
    next
  }
  print line
}
`;

/**
 * The shell function that neutralizes what a data directory from a backup could run, at its next start and after:
 * `pitrus_neutralize <directory> <major> <filter>`, the filter being the file of SANITIZE_AWK. It filters both
 * configuration files, disables every line of pg_hosts.conf (PostgreSQL 19 reads it for the SNI of TLS, and one of its
 * columns is a command that gives a key's passphrase), and appends, for good, the settings that turn archiving and the
 * SNI off. The commands that give a secret it disabled are named on its output and in the setting
 * `pitrus.disabled_secret_commands`, which the restore summary reads.
 */
export const NEUTRALIZE_FUNCTION = sh`pitrus_neutralize() {
  # pg_cron stays loaded where its library knows cron.launch_active_jobs (1.6 and later), which keeps its jobs from
  # starting; an older one leaves shared_preload_libraries.
  cron=remove
  if library=$(pg_config --pkglibdir 2>/dev/null) &&
    grep -q launch_active_jobs "$library/pg_cron.so" 2>/dev/null; then
    cron=keep
  fi
  rm -f "$3.secrets"
  for file in postgresql.conf postgresql.auto.conf; do
    [ -f "$1/$file" ] || continue
    awk -v cron="$cron" -v report="$3.secrets" -f "$3" "$1/$file" >"$1/$file.pitrus"
    mv "$1/$file.pitrus" "$1/$file"
  done
  # Names of the filter's own list alone: nothing of the backup is written back.
  secrets=""
  if [ -s "$3.secrets" ]; then
    secrets=$(sort -u "$3.secrets" | tr '\n' ',' | sed 's/,$//')
    echo "Disabled in the backup's configuration files: $secrets. A backup never makes a command run;" \
      "if the copy needs one to start or to read its data, set it in the start-up arguments of the original database."
  fi
  rm -f "$3.secrets"
  if [ -f "$1/pg_hosts.conf" ]; then
    sed 's/^/# Disabled by Pitrus at restore: /' "$1/pg_hosts.conf" >"$1/pg_hosts.conf.pitrus"
    mv "$1/pg_hosts.conf.pitrus" "$1/pg_hosts.conf"
  fi
  {
    echo
    echo "# Written by Pitrus: settings that run commands, neutralized for good."
    echo "# A restored database never archives into the original's archive."
    echo "archive_mode = 'off'"
    echo "archive_command = ''"
    echo "archive_library = ''"
    echo "archive_cleanup_command = ''"
    echo "recovery_end_command = ''"
    echo "# A restored database acts on nothing outside: its subscriptions stay stopped (as pg_upgrade keeps them),"
    echo "# no standby is waited for, and the scheduled jobs of pg_cron and TimescaleDB do not run."
    echo "max_logical_replication_workers = 0"
    echo "synchronous_standby_names = ''"
    echo "cron.launch_active_jobs = off"
    echo "timescaledb.max_background_workers = 0"
    if [ "$2" -ge 19 ]; then
      echo "ssl_sni = 'off'"
    fi
    echo "# The commands that give a secret, disabled in the files above, for the restore summary."
    echo "pitrus.disabled_secret_commands = '$secrets'"
  } >>"$1/postgresql.auto.conf"
}
`;

/**
 * The shell function that checks what a backup extracted into a folder holds: `pitrus_check_files <folder>`. Only
 * files and folders, as pg_basebackup sends them (it skips links, and sends pg_wal as a folder): a link, a FIFO or a
 * device is refused, a link of pg_tblspc as a tablespace, which Pitrus does not support, and so is a tablespace map.
 * Then no bit setuid or setgid is left. From there on, the scripts read and write through no link.
 */
export const CHECK_FILES_FUNCTION = sh`pitrus_check_files() {
  if [ -d "$1/pg_tblspc" ] && [ -n "$(find "$1/pg_tblspc" -mindepth 1 | head -n 1)" ]; then
    fail "Refused: the backup holds a tablespace, which Pitrus does not support."
  fi
  if [ -s "$1/tablespace_map" ]; then
    fail "Refused: the backup holds a tablespace map, and Pitrus does not support tablespaces."
  fi
  special=$(find "$1" ! -type f ! -type d | head -n 1)
  if [ -n "$special" ]; then
    fail "Refused: the backup holds $(printf '%s' "\${special#"$1"/}" | tr -c '[:alnum:]._/-' '?'), which is neither a file nor a folder."
  fi
  chmod -R ug-s "$1"
}
`;

/**
 * The image check of a restore, first task of its first job, before anything is downloaded or written: the release of
 * the image's binaries, as `postgres --version` names it, against the latest release that wrote the chains. Another
 * family, or an older release of the family, stops the restore, naming both; a later release of the family goes on.
 * A pre-release is its family alone: only the same one restores it.
 */
export const CHECK_IMAGE = sh`set -eu
export LC_ALL=C

release=$(postgres --version | sed -n 's/^postgres (PostgreSQL) \([^ ]*\).*/\1/p')
refuse() {
  echo "Refused: this image runs PostgreSQL \${release:-of an unknown version}, $1 PostgreSQL $PITRUS_WRITTEN_BY, which wrote the chains to restore." >&2
  exit 1
}
case "$PITRUS_FAMILY" in
  *[!0-9]*)
    [ "$release" = "$PITRUS_FAMILY" ] || refuse "not"
    ;;
  *)
    case "$release" in
      "$PITRUS_FAMILY") minor=0 ;;
      "$PITRUS_FAMILY".*) minor=\${release#"$PITRUS_FAMILY".} ;;
      *) refuse "of another family than" ;;
    esac
    case "$minor" in
      "" | *[!0-9]*) refuse "of another family than" ;;
    esac
    [ "$minor" -ge "$PITRUS_MINOR" ] || refuse "older than"
    ;;
esac
echo "This image runs PostgreSQL $release, which restores the chains PostgreSQL $PITRUS_WRITTEN_BY wrote."
`;

/**
 * Before the first start, on the database's image, with the data volume and the work volume: reconstructs the data
 * directory from the backups (extracted, then combined by `pg_combinebackup` of the database's version), puts the
 * segments into pg_wal, a partial one padded to a whole segment, neutralizes the settings that run commands, and asks
 * for a recovery to the target, or to the end of the log when no transaction ends after the target. Runs again
 * without change once done; refuses a data volume that already holds a database.
 */
export const RECONSTRUCT = sh`set -eu
umask 077
export LC_ALL=C TZ=UTC

data=$PITRUS_DATA
progress="$PITRUS_WORK/.pitrus-restore"
fail() {
  echo "$1" >&2
  exit 1
}
${CHECK_FILES_FUNCTION}
${NEUTRALIZE_FUNCTION}
# The data directory: the copy's PGDATA, from its start-up, or the image's, when it lies inside the data volume (the
# images of PostgreSQL 18 and later mount the volume above it), the volume itself otherwise.
pgdata=\${PITRUS_PGDATA:-\${PGDATA:-}}
case "$pgdata" in
  "$data"/*) target=\${pgdata%/} ;;
  *) target=$data ;;
esac

if [ -e "$progress/done" ]; then
  echo "The data directory is already reconstructed."
  exit 0
fi
if [ -e "$progress/started" ]; then
  echo "Resuming an interrupted reconstruction: starting it over."
  if [ -d "$target" ]; then
    find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  fi
elif [ -d "$target" ] && [ -n "$(ls -A "$target" | grep -v -x 'lost+found' || true)" ]; then
  fail "Refused: the data volume already holds files."
fi

version=$(postgres --version | sed -n 's/^postgres (PostgreSQL) \([0-9]*\).*/\1/p')
[ "$version" = "$PITRUS_MAJOR" ] || fail "This image runs PostgreSQL $version, not $PITRUS_MAJOR."
# The lists, from their files: a shell variable, never exported, has no limit of the system.
PITRUS_BACKUPS=$(cat "$PITRUS_BACKUPS_FILE")
PITRUS_SEGMENTS=$(cat "$PITRUS_SEGMENTS_FILE")
backups=$(printf '%s\n' "$PITRUS_BACKUPS" | grep -c . || true)
[ "$backups" -ge 1 ] || fail "A restore needs a full backup."
[ -n "$(printf '%s\n' "$PITRUS_SEGMENTS" | grep . || true)" ] || fail "A restore needs the log from its backup on."

mkdir -p "$progress" "$target"
: >"$progress/started"

# The backups: a single full one is extracted in place; a chain is extracted into the work volume, then combined.
# Files are owned by who extracts them, with the permissions of the umask.
if [ "$backups" -eq 1 ]; then
  tar --no-same-owner --no-same-permissions -xzf "$PITRUS_WORK/$(printf '%s\n' "$PITRUS_BACKUPS" | grep . | head -n 1)" \
    -C "$target"
  pitrus_check_files "$target"
else
  set --
  number=0
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    number=$((number + 1))
    directory="$progress/backup-$number"
    rm -rf "$directory"
    mkdir -p "$directory"
    tar --no-same-owner --no-same-permissions -xzf "$PITRUS_WORK/$file" -C "$directory"
    pitrus_check_files "$directory"
    set -- "$@" "$directory"
  done <<EOF
$PITRUS_BACKUPS
EOF
  pg_combinebackup -o "$target" "$@"
  rm -rf "$progress"/backup-*
  pitrus_check_files "$target"
fi
[ "$(cat "$target/PG_VERSION")" = "$PITRUS_MAJOR" ] || fail "The backup is not of PostgreSQL $PITRUS_MAJOR."
rm -f "$target/postmaster.pid" "$target/postmaster.opts" "$target/standby.signal" "$target/recovery.signal" \
  "$target/recovery.conf"
mkdir -p "$target/pg_wal/archive_status"

# The segments, named after their timeline and position.
size=$(pg_controldata "$target" | sed -n 's/^Bytes per WAL segment: *//p')
[ -n "$size" ] || fail "pg_controldata gives no segment size."
per_id=$((0x100000000 / size))
count=0
while read -r file timeline lsn complete; do
  [ -n "$file" ] || continue
  high=\${lsn%/*}
  low=\${lsn#*/}
  position=$(( (0x$high << 32) | 0x$low ))
  segment=$((position / size))
  name=$(printf '%08X%08X%08X' "$timeline" $((segment / per_id)) $((segment % per_id)))
  gzip -dc "$PITRUS_WORK/$file" >"$target/pg_wal/$name.pitrus"
  length=$(wc -c <"$target/pg_wal/$name.pitrus")
  length=$((length))
  if [ "$complete" = 1 ]; then
    [ "$length" -eq "$size" ] || fail "Segment $name holds $length bytes instead of $size."
  else
    [ "$length" -le "$size" ] || fail "Partial segment $name holds more than a segment."
    echo "Segment $name is partial: $length bytes received, padded with zeros."
    truncate -s "$size" "$target/pg_wal/$name.pitrus"
  fi
  mv "$target/pg_wal/$name.pitrus" "$target/pg_wal/$name"
  count=$((count + 1))
done <<EOF
$PITRUS_SEGMENTS
EOF

# Recovery stops before the first transaction that ends after the target; when none does, it would end in an error
# ("recovery ended before configured recovery target was reached"), so it replays the whole log instead: what the
# log holds was then all written by the target. pg_waldump of the database's own version reads the end times.
stop=1
first=$(ls "$target/pg_wal" | grep -E '^[0-9A-F]{24}$' | sort | head -n 1 || true)
final=$(ls "$target/pg_wal" | grep -E '^[0-9A-F]{24}$' | sort | tail -n 1 || true)
if [ -z "$first" ]; then
  stop=0
  echo "No segment: recovery will replay what the backups hold."
elif command -v pg_waldump >/dev/null 2>&1; then
  # With a start segment only, pg_waldump reads that segment alone: the last one bounds the reading. It ends without
  # an error at the end of the last segment, or with one on the first record it cannot read: the end of the log is a
  # record of length 0 or a page of zeros (after a partial segment). Any other error is a log it could not read: the
  # restore stops there rather than replay a log it could not check.
  if pg_waldump --rmgr=Transaction --path="$target/pg_wal" "$first" "$final" >"$progress/waldump.out" \
    2>"$progress/waldump.err"; then
    echo "pg_waldump read the log to the end of its last segment."
  else
    ending=$(tail -n 1 "$progress/waldump.err")
    if printf '%s\n' "$ending" |
      grep -Eq 'invalid record length at [0-9A-F]+/[0-9A-F]+: (wanted|expected at least) [0-9]+, got 0$|invalid magic number 0000 in '; then
      echo "pg_waldump reached the end of the log: $ending"
    else
      cat "$progress/waldump.err" >&2
      fail "pg_waldump could not read the log to its end, so the restore cannot tell whether it reaches the target."
    fi
  fi
  later=$(awk -v target="$PITRUS_TARGET_TEXT" '
    /desc: (COMMIT|ABORT)/ {
      if (match($0, /[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9][.0-9]*/)) {
        time = substr($0, RSTART, RLENGTH)
        if (length(time) == 19) time = time ".000000"
        if (time > target) later++
        if (time > last) last = time
      }
    }
    END { print later + 0, (last == "" ? "none" : last) }' "$progress/waldump.out")
  rm -f "$progress/waldump.out" "$progress/waldump.err"
  last=\${later#* }
  later=\${later%% *}
  echo "The last transaction of the log ends at $last (UTC); $later end after the target."
  if [ "$later" -eq 0 ]; then
    stop=0
  fi
else
  echo "pg_waldump is missing from this image: the recovery stops at the target, and fails if no transaction ends after it."
fi

# Settings that run commands, from the backup, are disabled; Pitrus's own settings come last.
cat >"$progress/sanitize.awk" <<'AWK'
${SANITIZE_AWK}AWK
pitrus_neutralize "$target" "$PITRUS_MAJOR" "$progress/sanitize.awk"
cat >>"$target/postgresql.auto.conf" <<EOF
# Restore settings for the restore to $PITRUS_TARGET, removed once the database is open.
restore_command = 'false'
recovery_target_timeline = 'current'
recovery_target_action = 'promote'
EOF
# The system identifier of the data directory the restore filled, which FINISH_RESTORE compares with the server's:
# a copy started on another folder, initialized empty, does not carry it.
system=$(pg_controldata "$target" | sed -n 's/^Database system identifier: *//p')
case "$system" in
  "" | *[!0-9]*) fail "pg_controldata gives no system identifier." ;;
esac
{
  echo "# Written by Pitrus: the data directory the restore filled, and the variables its copy was started without."
  echo "pitrus.restored_system_identifier = '$system'"
  echo "pitrus.left_out_variables = '$PITRUS_LEFT_OUT'"
} >>"$target/postgresql.auto.conf"
if [ "$stop" -eq 1 ]; then
  echo "recovery_target_time = '$PITRUS_TARGET'" >>"$target/postgresql.auto.conf"
  echo "Recovery will stop at $PITRUS_TARGET."
else
  echo "No transaction ends after $PITRUS_TARGET: recovery will replay the whole log."
fi
: >"$target/recovery.signal"

chown -R postgres:postgres "$data"
chmod 700 "$target"
rm -f "$progress/sanitize.awk"
: >"$progress/done"
echo "Data directory reconstructed from $backups backups and $count segments."
`;

/**
 * After the first start, through the network: waits until the restored database has replayed the log and opened for
 * writes, checks that it runs the data directory the restore filled (its system identifier, which RECONSTRUCT wrote
 * in `pitrus.restored_system_identifier`), then removes the restore settings. The settings that run commands stay
 * neutralized, and Pitrus's own settings stay, so that the check holds when the task runs again.
 */
export const FINISH_RESTORE = sh`${NETWORK_PRELUDE}
pitrus_wait_ready
pitrus_guard_session
database=$(pitrus_database)
waited=0
until [ "$(PGDATABASE=$database psql -X -q -At -c "SELECT pg_catalog.pg_is_in_recovery()" 2>/dev/null || true)" = f ]; do
  if [ "$waited" -ge "\${PITRUS_WAIT_SECONDS:-300}" ]; then
    echo "The restored database has not finished replaying the log." >&2
    exit 1
  fi
  sleep 2
  waited=$((waited + 2))
done
# The server runs the data directory the restore filled, not another folder its start-up points it at: a folder
# initialized empty would open at once, as if restored.
same=$(PGDATABASE=$database psql -X -q -At -v ON_ERROR_STOP=1 -c "SELECT coalesce(pg_catalog.current_setting('pitrus.restored_system_identifier', true) = (SELECT system_identifier::pg_catalog.text FROM pg_catalog.pg_control_system()), false)")
if [ "$same" != t ]; then
  echo "Refused: the restored database runs another data directory than the one the restore filled. Its start-up points the server at another folder." >&2
  exit 1
fi
PGDATABASE=$database psql -X -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
ALTER SYSTEM RESET restore_command;
ALTER SYSTEM RESET recovery_target_time;
ALTER SYSTEM RESET recovery_target_action;
ALTER SYSTEM RESET recovery_target_timeline;
SELECT pg_catalog.pg_reload_conf();
SQL
echo "The restored database is open for writes; its restore settings are removed."
`;

/** The settings a repoint gives back, as an SQL list of literals. */
const GIVEN_BACK_SQL = GIVEN_BACK.map((name) => `'${name}'`).join(", ");

/**
 * Gives a repointed copy its working settings (docs/adr/0036), with the main account, the copy reached through libpq's
 * variables and the original through PITRUS_ORIGINAL_HOST, _PORT, _ACCOUNT and _PASSWORD. First it refuses, writing
 * nothing, what the copy could not start with: settings it may not change (`allow_alter_system` off), or a library of
 * the original's `shared_preload_libraries` given by a path, or missing from the copy's image. Then it disables the
 * copy's enabled subscriptions, whose slots are the original's, and writes into the copy's `postgresql.auto.conf` the
 * original's settings that the restore kept off, as the original runs them now, or resets those the original leaves at
 * their default. It reloads nothing: they take effect when the copy restarts. Its output names settings and
 * subscriptions, never a value: `pitrus-refused<TAB>code<TAB>name`, `pitrus-subscription-disabled<TAB>database<TAB>
 * subscription`, `pitrus-given-back<TAB>setting`, `pitrus-kept-off<TAB>setting<TAB>reason`, then `pitrus-working-done`.
 * Names are written as RESTORE_SUMMARY writes them. Exits with 1 when it refused.
 */
export const WORKING_SETTINGS = sh`${NETWORK_PRELUDE}
tab=$(printf '\t')
# The original, in a subshell: libpq's variables of its own, and no guard, since it is the person's own database.
pitrus_on_original() (
  PGHOST=$PITRUS_ORIGINAL_HOST
  PGPORT=$PITRUS_ORIGINAL_PORT
  PGUSER=$PITRUS_ORIGINAL_ACCOUNT
  PGPASSWORD=$PITRUS_ORIGINAL_PASSWORD
  PGOPTIONS=
  export PGHOST PGPORT PGUSER PGPASSWORD PGOPTIONS
  "$@"
)
pitrus_wait_ready
pitrus_on_original pitrus_wait_ready
original=$(pitrus_on_original pitrus_database)
pitrus_guard_session
database=$(pitrus_database)

# What the original runs with, read as it runs: its libraries, then whether it waits for standbys or reads an SNI file.
PITRUS_LIBRARIES=$(pitrus_on_original psql -X -q -At -v ON_ERROR_STOP=1 -d "$original" \
  -c "SELECT pg_catalog.current_setting('shared_preload_libraries')")
export PITRUS_LIBRARIES
kept_off=$(pitrus_on_original psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 -d "$original" <<'SQL'
SELECT 'pitrus-kept-off', 'synchronous_standby_names', 'waits-for-standbys'
WHERE pg_catalog.current_setting('synchronous_standby_names') <> '';
SELECT 'pitrus-kept-off', 'ssl_sni', 'reads-restored-file'
WHERE coalesce(pg_catalog.current_setting('ssl_sni', true), 'off') = 'on';
SQL
)

# What the copy could not start with, or could not be given: nothing is written then.
refused=$(PGDATABASE=$database psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 <<'SQL'
\getenv libraries PITRUS_LIBRARIES
SELECT 'pitrus-refused', 'settings-locked', ''
WHERE coalesce(pg_catalog.current_setting('allow_alter_system', true), 'on') = 'off';
WITH listed AS (
  SELECT pg_catalog.btrim(i.item) AS item
  FROM pg_catalog.unnest(pg_catalog.string_to_array(:'libraries', ',')) AS i(item)
), items AS (
  -- A name the server quotes, as it quotes a path, read without its quotes.
  SELECT CASE WHEN l.item ~ '^".*"$'
              THEN pg_catalog.replace(pg_catalog.substr(l.item, 2, pg_catalog.length(l.item) - 2), '""', '"')
              ELSE l.item END AS item
  FROM listed l
), named AS (
  SELECT pg_catalog.regexp_replace(pg_catalog.regexp_replace(item, '^[$]libdir/', ''), '[.]so$', '') AS name
  FROM items WHERE item <> ''
)
SELECT 'pitrus-refused',
  CASE WHEN n.name !~ '^[A-Za-z0-9_.-]+$' THEN 'library-by-path' ELSE 'library-missing' END,
  ${escaped("n.name")}
FROM named n
WHERE n.name !~ '^[A-Za-z0-9_.-]+$'
  OR pg_catalog.pg_stat_file(
       (SELECT c.setting FROM pg_catalog.pg_config c WHERE c.name = 'PKGLIBDIR') || '/' || n.name || '.so', true
     ) IS NULL;
SQL
)
if [ -n "$refused" ]; then
  printf '%s\n' "$refused"
  exit 1
fi

# The copy's subscriptions: their slots are the original's, so they stay disabled once workers run again.
names=$(PGDATABASE=$database psql -X -q -At -v ON_ERROR_STOP=1 \
  -c "SELECT datname FROM pg_catalog.pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname")
while IFS= read -r name; do
  [ -n "$name" ] || continue
  PGDATABASE=$name psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'pitrus-subscription-disabled', ${escaped("pg_catalog.current_database()")}, ${escaped("s.subname")}
FROM pg_catalog.pg_subscription s
WHERE s.subenabled
  AND s.subdbid = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
ORDER BY s.subname;
SELECT pg_catalog.format('ALTER SUBSCRIPTION %I DISABLE', s.subname)
FROM pg_catalog.pg_subscription s
WHERE s.subenabled
  AND s.subdbid = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
\gexec
SQL
done <<NAMES
$names
NAMES

# The original's settings, as statements kept in a variable of the shell: never in a file, never printed, since an
# archive command may hold a secret. The names come from the list below alone.
statements=$(pitrus_on_original psql -X -q -At -v ON_ERROR_STOP=1 -d "$original" <<'SQL'
SELECT CASE WHEN s.source = 'default' THEN pg_catalog.format('ALTER SYSTEM RESET %s;', s.name)
       ELSE pg_catalog.format('ALTER SYSTEM SET %s = %L;', s.name, pg_catalog.current_setting(s.name)) END
FROM pg_catalog.pg_settings s
WHERE s.name IN (${GIVEN_BACK_SQL})
ORDER BY s.name;
SQL
)
given=$(pitrus_on_original psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 -d "$original" <<'SQL'
SELECT 'pitrus-given-back', s.name
FROM pg_catalog.pg_settings s
WHERE s.name IN (${GIVEN_BACK_SQL})
ORDER BY s.name;
SQL
)
{
  # No log of this session writes a statement, nor its value.
  echo "SET log_statement = 'none';"
  echo "SET log_min_error_statement = panic;"
  echo "SET log_min_duration_statement = -1;"
  echo "SET log_min_duration_sample = -1;"
  echo "SET log_transaction_sample_rate = 0;"
  echo "SET track_activities = off;"
  printf '%s\n' "$statements"
} | PGDATABASE=$database psql -X -q -v ON_ERROR_STOP=1 >/dev/null
[ -z "$given" ] || printf '%s\n' "$given"
[ -z "$kept_off" ] || printf '%s\n' "$kept_off"
# The commands that give a secret, which the restore disabled in the backup's files: the copy keeps them off.
PGDATABASE=$database psql -X -q -At -F "$tab" -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'pitrus-kept-off', s.name, 'gives-secret-by-command'
FROM (VALUES (1, 'ssl_passphrase_command'), (2, 'pgsodium.getkey_script')) AS s(rank, name)
WHERE s.name = ANY (pg_catalog.string_to_array(
  coalesce(pg_catalog.current_setting('pitrus.disabled_secret_commands', true), ''), ','))
ORDER BY s.rank;
SQL
echo pitrus-working-done
`;
