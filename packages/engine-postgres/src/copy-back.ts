// The copy back of a restored database into the original (docs/adr/0029), and its check before the person confirms
// it. Each database of the original is replaced in one transaction: everything it holds removed (event triggers,
// publications, large objects, extensions, foreign servers and wrappers, every schema), then the restored database's
// archive loaded, the transaction committed only once all of it was read. What the restored database does not have
// goes with it; what lives outside the databases stays (accounts, the instance's settings, the databases' own settings,
// subscriptions, replication slots). The check lists what the copy removes, and the copy stops if that list changed
// since the person confirmed it. A database that holds TimescaleDB is loaded in its restoring mode, and its restore
// ended once every database holds its copy.

import {
  type AddOnDatabase,
  COPY_BACK_CHECK_TASK,
  type CopiedDatabase,
  COPY_BACK_LOG_PER_BYTE,
  type CopyBackCheck,
  type CopyBackExpectation,
  type ConnectedSession,
  type DatabaseAccess,
  type JobTask,
  type OutdatedTool,
  type RemovedObject,
  type TaskVariable,
  UnreadableCheckError,
} from "@pitrus/core";

import { DUMP_CHECK, GUARD_OPTIONS, REQUIRE_AUTH, sh } from "./scripts.js";

/** The first word of every line of the check's report. */
export const COPY_BACK_REPORT = "pitrus-copy-back";

/** How many of the objects removed the check prints; it counts them all. */
export const PRINTED_REMOVED_OBJECTS = 200;

/** How many of the client sessions connected the check prints. */
export const PRINTED_SESSIONS = 50;

/** How many of the roles missing from the original the check prints. */
export const PRINTED_ROLES = 50;

/** How long the removal waits for a lock before it gives up, the original left as it was. */
export const COPY_BACK_LOCK_TIMEOUT = "30s";

/**
 * The objects of the database connected to that a copy back removes or replaces, one per line, as JSON: its kind
 * and its identity, as `pg_identify_object` writes them. Members of an extension are left out: the extension stands
 * for them. The columns of the relations that have some are listed too, so that a column added after the target
 * shows among the objects removed.
 */
export const OBJECTS_SQL = `WITH spaces AS (
  SELECT oid FROM pg_catalog.pg_namespace
  WHERE nspname OPERATOR(pg_catalog.<>) ALL (ARRAY['pg_catalog', 'information_schema'])
    AND nspname OPERATOR(pg_catalog.!~) '^pg_(toast|temp_|toast_temp_)'
), objects (classid, objid, objsubid) AS (
  SELECT 'pg_catalog.pg_namespace'::pg_catalog.regclass, oid, 0 FROM spaces
  UNION ALL SELECT 'pg_catalog.pg_class'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_class
    WHERE relnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_class'::pg_catalog.regclass, a.attrelid, a.attnum FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) a.attrelid
    WHERE c.relnamespace IN (SELECT oid FROM spaces) AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped
      AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r', 'p', 'v', 'm', 'f', 'c']::"char"[])
  UNION ALL SELECT 'pg_catalog.pg_proc'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_proc
    WHERE pronamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_type'::pg_catalog.regclass, t.oid, 0 FROM pg_catalog.pg_type t
    WHERE t.typnamespace IN (SELECT oid FROM spaces)
      AND NOT (t.typcategory OPERATOR(pg_catalog.=) 'A' AND t.typelem OPERATOR(pg_catalog.<>) 0)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_class c
                      WHERE c.oid OPERATOR(pg_catalog.=) t.typrelid AND c.relkind OPERATOR(pg_catalog.<>) 'c')
  UNION ALL SELECT 'pg_catalog.pg_constraint'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_constraint
    WHERE connamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_trigger'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'pg_catalog.pg_policy'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_policy
  UNION ALL SELECT 'pg_catalog.pg_rewrite'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_rewrite
    WHERE rulename OPERATOR(pg_catalog.<>) '_RETURN'
  UNION ALL SELECT 'pg_catalog.pg_extension'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_extension
  UNION ALL SELECT 'pg_catalog.pg_event_trigger'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_event_trigger
  UNION ALL SELECT 'pg_catalog.pg_publication'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_publication
  UNION ALL SELECT 'pg_catalog.pg_foreign_data_wrapper'::pg_catalog.regclass, oid, 0
    FROM pg_catalog.pg_foreign_data_wrapper
  UNION ALL SELECT 'pg_catalog.pg_foreign_server'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_foreign_server
  UNION ALL SELECT 'pg_catalog.pg_largeobject'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_largeobject_metadata
  UNION ALL SELECT 'pg_catalog.pg_collation'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_collation
    WHERE collnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_conversion'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_conversion
    WHERE connamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_operator'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_operator
    WHERE oprnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_opclass'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_opclass
    WHERE opcnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_opfamily'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_opfamily
    WHERE opfnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_ts_config'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_ts_config
    WHERE cfgnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_ts_dict'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_ts_dict
    WHERE dictnamespace IN (SELECT oid FROM spaces)
  UNION ALL SELECT 'pg_catalog.pg_statistic_ext'::pg_catalog.regclass, oid, 0 FROM pg_catalog.pg_statistic_ext
    WHERE stxnamespace IN (SELECT oid FROM spaces)
)
SELECT DISTINCT pg_catalog.to_json(i.type)::pg_catalog.text OPERATOR(pg_catalog.||) ','
  OPERATOR(pg_catalog.||) pg_catalog.to_json(i.identity)::pg_catalog.text
FROM objects o, pg_catalog.pg_identify_object(o.classid, o.objid, o.objsubid) i
WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid OPERATOR(pg_catalog.=) o.classid
                    AND d.objid OPERATOR(pg_catalog.=) o.objid AND d.deptype OPERATOR(pg_catalog.=) 'e');
`;

/**
 * Removes everything a database holds that a dump writes, in the transaction that loads the dump after: no lock is
 * waited for longer than {@link COPY_BACK_LOCK_TIMEOUT}, and a failure leaves the database as it was. The event
 * triggers of an extension, such as TimescaleDB's, go with it: PostgreSQL refuses to drop them alone.
 */
export const WIPE_SQL = `SET search_path = pg_catalog, pg_temp;
SET lock_timeout = '${COPY_BACK_LOCK_TIMEOUT}';
DO $pitrus$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT e.evtname FROM pg_catalog.pg_event_trigger e
           WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_depend d
                             WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_event_trigger'::pg_catalog.regclass
                               AND d.objid OPERATOR(pg_catalog.=) e.oid
                               AND d.deptype OPERATOR(pg_catalog.=) 'e') LOOP
    EXECUTE pg_catalog.format('DROP EVENT TRIGGER %I', r.evtname);
  END LOOP;
  FOR r IN SELECT pubname FROM pg_catalog.pg_publication LOOP
    EXECUTE pg_catalog.format('DROP PUBLICATION %I', r.pubname);
  END LOOP;
  FOR r IN SELECT oid FROM pg_catalog.pg_largeobject_metadata LOOP
    PERFORM pg_catalog.lo_unlink(r.oid);
  END LOOP;
  FOR r IN SELECT extname FROM pg_catalog.pg_extension WHERE extname OPERATOR(pg_catalog.<>) 'plpgsql' LOOP
    EXECUTE pg_catalog.format('DROP EXTENSION IF EXISTS %I CASCADE', r.extname);
  END LOOP;
  FOR r IN SELECT srvname FROM pg_catalog.pg_foreign_server LOOP
    EXECUTE pg_catalog.format('DROP SERVER IF EXISTS %I CASCADE', r.srvname);
  END LOOP;
  FOR r IN SELECT fdwname FROM pg_catalog.pg_foreign_data_wrapper LOOP
    EXECUTE pg_catalog.format('DROP FOREIGN DATA WRAPPER IF EXISTS %I CASCADE', r.fdwname);
  END LOOP;
  FOR r IN SELECT nspname FROM pg_catalog.pg_namespace
           WHERE nspname OPERATOR(pg_catalog.<>) ALL (ARRAY['pg_catalog', 'information_schema'])
             AND nspname OPERATOR(pg_catalog.!~) '^pg_(toast|temp_|toast_temp_)' LOOP
    EXECUTE pg_catalog.format('DROP SCHEMA IF EXISTS %I CASCADE', r.nspname);
  END LOOP;
END
$pitrus$;
RESET lock_timeout;
`;

/**
 * The schema public as PostgreSQL 15 and later create it with a database, which a dump does not create: loaded after
 * the removal when the restored database has one, its owner and its privileges then set by the dump as they differ.
 */
export const PUBLIC_SCHEMA_SQL = `CREATE SCHEMA public AUTHORIZATION pg_database_owner;
COMMENT ON SCHEMA public IS 'standard public schema';
GRANT USAGE ON SCHEMA public TO PUBLIC;
`;

/** The version of TimescaleDB the database connected to holds, nothing when it holds none. */
export const TIMESCALEDB_HELD_SQL = `SELECT e.extversion FROM pg_catalog.pg_extension e
WHERE e.extname OPERATOR(pg_catalog.=) 'timescaledb'`;

/** The version of TimescaleDB the instance's image creates when nothing names one, as a dump's CREATE EXTENSION does. */
export const TIMESCALEDB_CREATED_SQL = `SELECT a.default_version FROM pg_catalog.pg_available_extensions a
WHERE a.name OPERATOR(pg_catalog.=) 'timescaledb'`;

/** The statement that updates TimescaleDB in a database, to the version its instance's image creates. */
export const TIMESCALEDB_UPDATE_SQL = "ALTER EXTENSION timescaledb UPDATE";

/**
 * The setting that puts TimescaleDB in its restoring mode, its hooks and triggers left out while a dump of its catalog
 * and chunks loads: for the copy's session only. TimescaleDB's own `timescaledb_pre_restore()` also writes it into
 * the database's settings, which the copy's transaction would commit: until `timescaledb_post_restore()` ran, every
 * session would start in that mode, and a row it wrote into a hypertable would go outside its chunks, where no query
 * reads it once the mode is off. That function also belongs to the extension the removal drops, which the original
 * may not hold.
 */
export const TIMESCALEDB_RESTORING_SQL = "SET timescaledb.restoring = on;\n";

/**
 * Keeps TimescaleDB's loader out of the rest of the session, once the removal dropped the extension the original held:
 * the session loaded its library at its first statement, and before 2.26 the loader refuses to create the extension
 * again in a session that loaded it, even at the same version ("has already been loaded with another version"). The
 * library stays loaded, its hooks in place, and the creation needs only its SQL objects: what the loader does itself
 * from 2.26. Only where the original holds the version the archive creates, which the copy checked: elsewhere the
 * loader must load it.
 */
export const TIMESCALEDB_LOADED_SQL = "SET timescaledb.disable_load = on;\n";

/**
 * Ends TimescaleDB's restore in the database connected to, where it holds the extension: its
 * `timescaledb_post_restore()` checks that the catalog loaded is of the extension's version, takes the restoring mode
 * off, starts the database's jobs again and, from PostgreSQL 19, points the checks of the foreign keys back at its own.
 * Nothing where it does not hold it.
 */
export const TIMESCALEDB_END_RESTORE_SQL = `DO $pitrus$
DECLARE
  home name;
BEGIN
  SELECT n.nspname INTO home FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace
  WHERE e.extname OPERATOR(pg_catalog.=) 'timescaledb';
  IF FOUND THEN
    EXECUTE pg_catalog.format('SELECT %I.timescaledb_post_restore()', home);
  END IF;
END
$pitrus$;
`;

/** The client sessions connected to the instance but this one and the agent's, which replicates with a role of its own. */
const SESSIONS_SQL = `SELECT pg_catalog.json_build_object('database', a.datname, 'account', a.usename,
    'application', a.application_name, 'client', COALESCE(pg_catalog.host(a.client_addr), ''))
FROM pg_catalog.pg_stat_activity a
WHERE a.backend_type OPERATOR(pg_catalog.=) 'client backend' AND a.pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
  AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r WHERE r.oid OPERATOR(pg_catalog.=) a.usesysid
                    AND r.rolreplication AND NOT r.rolsuper)
ORDER BY a.datname, a.usename, a.pid`;

/**
 * The settings of the instance the check reads: the entries of its lock table, which PostgreSQL sizes at
 * max_locks_per_transaction × (the backends it may run + max_prepared_transactions), and how much log it keeps at
 * most: max_wal_size, and max_slot_wal_keep_size for the slot of the agent (null when unbounded).
 */
const SETTINGS_SQL = `SELECT pg_catalog.json_build_object(
  'lockTable', pg_catalog.current_setting('max_locks_per_transaction')::pg_catalog.int8 OPERATOR(pg_catalog.*) (
    pg_catalog.current_setting('max_connections')::pg_catalog.int8
    OPERATOR(pg_catalog.+) COALESCE(pg_catalog.current_setting('autovacuum_worker_slots', true),
      pg_catalog.current_setting('autovacuum_max_workers'))::pg_catalog.int8
    OPERATOR(pg_catalog.+) 1
    OPERATOR(pg_catalog.+) pg_catalog.current_setting('max_worker_processes')::pg_catalog.int8
    OPERATOR(pg_catalog.+) pg_catalog.current_setting('max_wal_senders')::pg_catalog.int8
    OPERATOR(pg_catalog.+) pg_catalog.current_setting('max_prepared_transactions')::pg_catalog.int8),
  'walSize', (SELECT pg_catalog.pg_size_bytes(s.setting OPERATOR(pg_catalog.||) s.unit) FROM pg_catalog.pg_settings s
              WHERE s.name OPERATOR(pg_catalog.=) 'max_wal_size'),
  'slotKeep', (SELECT CASE WHEN s.setting OPERATOR(pg_catalog.=) '-1' THEN NULL
                      ELSE pg_catalog.pg_size_bytes(s.setting OPERATOR(pg_catalog.||) s.unit) END
               FROM pg_catalog.pg_settings s WHERE s.name OPERATOR(pg_catalog.=) 'max_slot_wal_keep_size'))`;

/**
 * The lock entries a copy back takes for each relation it creates: measured at 3 rows of pg_locks at most on PostgreSQL
 * 15 to 19, 2 distinct entries, for tables, indexes, sequences, views and TOAST tables alike (docs/adr/0029).
 */
export const LOCKS_PER_CREATED_RELATION = 3;

/**
 * The objects other than relations that loading a dump locks, one entry each. Those it creates and gives an owner
 * (`ALTER … OWNER TO`): every row of these catalogs that PostgreSQL did not create with the database, but the members
 * of an extension, which the extension's script creates and the query counts once each; the types, but arrays and the
 * row types of relations, which come with what they describe. And those without an owner that it gives a comment or a
 * security label (`COMMENT ON`, `SECURITY LABEL`): constraints, policies, rules, triggers, access methods, casts and
 * transforms.
 */
const CREATED_OBJECTS_SQL = `(WITH member AS (
    SELECT classid, objid FROM pg_catalog.pg_depend WHERE deptype OPERATOR(pg_catalog.=) 'e'),
  created AS (
    SELECT 'pg_catalog.pg_proc'::pg_catalog.regclass AS catalog, oid FROM pg_catalog.pg_proc
    UNION ALL SELECT 'pg_catalog.pg_namespace'::pg_catalog.regclass, oid FROM pg_catalog.pg_namespace
    UNION ALL SELECT 'pg_catalog.pg_operator'::pg_catalog.regclass, oid FROM pg_catalog.pg_operator
    UNION ALL SELECT 'pg_catalog.pg_opclass'::pg_catalog.regclass, oid FROM pg_catalog.pg_opclass
    UNION ALL SELECT 'pg_catalog.pg_opfamily'::pg_catalog.regclass, oid FROM pg_catalog.pg_opfamily
    UNION ALL SELECT 'pg_catalog.pg_collation'::pg_catalog.regclass, oid FROM pg_catalog.pg_collation
    UNION ALL SELECT 'pg_catalog.pg_conversion'::pg_catalog.regclass, oid FROM pg_catalog.pg_conversion
    UNION ALL SELECT 'pg_catalog.pg_ts_config'::pg_catalog.regclass, oid FROM pg_catalog.pg_ts_config
    UNION ALL SELECT 'pg_catalog.pg_ts_dict'::pg_catalog.regclass, oid FROM pg_catalog.pg_ts_dict
    UNION ALL SELECT 'pg_catalog.pg_ts_parser'::pg_catalog.regclass, oid FROM pg_catalog.pg_ts_parser
    UNION ALL SELECT 'pg_catalog.pg_ts_template'::pg_catalog.regclass, oid FROM pg_catalog.pg_ts_template
    UNION ALL SELECT 'pg_catalog.pg_statistic_ext'::pg_catalog.regclass, oid FROM pg_catalog.pg_statistic_ext
    UNION ALL SELECT 'pg_catalog.pg_publication'::pg_catalog.regclass, oid FROM pg_catalog.pg_publication
    UNION ALL SELECT 'pg_catalog.pg_event_trigger'::pg_catalog.regclass, oid FROM pg_catalog.pg_event_trigger
    UNION ALL SELECT 'pg_catalog.pg_foreign_data_wrapper'::pg_catalog.regclass, oid
      FROM pg_catalog.pg_foreign_data_wrapper
    UNION ALL SELECT 'pg_catalog.pg_foreign_server'::pg_catalog.regclass, oid FROM pg_catalog.pg_foreign_server
    UNION ALL SELECT 'pg_catalog.pg_extension'::pg_catalog.regclass, oid FROM pg_catalog.pg_extension
    UNION ALL SELECT 'pg_catalog.pg_language'::pg_catalog.regclass, oid FROM pg_catalog.pg_language
    UNION ALL SELECT 'pg_catalog.pg_type'::pg_catalog.regclass, t.oid FROM pg_catalog.pg_type t
      WHERE NOT (t.typcategory OPERATOR(pg_catalog.=) 'A' AND t.typelem OPERATOR(pg_catalog.<>) 0)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_class r WHERE r.oid OPERATOR(pg_catalog.=) t.typrelid
                          AND r.relkind OPERATOR(pg_catalog.<>) 'c'))
  SELECT (SELECT pg_catalog.count(*) FROM created
          WHERE created.oid OPERATOR(pg_catalog.>=) 16384
            AND NOT EXISTS (SELECT FROM member WHERE member.classid OPERATOR(pg_catalog.=) created.catalog
                              AND member.objid OPERATOR(pg_catalog.=) created.oid))
    OPERATOR(pg_catalog.+) (SELECT pg_catalog.count(*) FROM member WHERE member.objid OPERATOR(pg_catalog.>=) 16384)
    OPERATOR(pg_catalog.+) (SELECT pg_catalog.count(*) FROM (
        SELECT classoid, objoid, objsubid FROM pg_catalog.pg_description
        UNION ALL SELECT classoid, objoid, objsubid FROM pg_catalog.pg_seclabel) AS noted
      WHERE noted.objsubid OPERATOR(pg_catalog.=) 0 AND noted.objoid OPERATOR(pg_catalog.>=) 16384
        AND noted.classoid OPERATOR(pg_catalog.=) ANY (ARRAY['pg_catalog.pg_constraint'::pg_catalog.regclass,
          'pg_catalog.pg_policy'::pg_catalog.regclass, 'pg_catalog.pg_rewrite'::pg_catalog.regclass,
          'pg_catalog.pg_trigger'::pg_catalog.regclass, 'pg_catalog.pg_am'::pg_catalog.regclass,
          'pg_catalog.pg_cast'::pg_catalog.regclass,
          'pg_catalog.pg_transform'::pg_catalog.regclass]::pg_catalog.oid[])))`;

/**
 * The size of the database connected to, the lock entries removing everything it holds takes, those loading it into
 * another database takes, and its name. Removing locks each object it drops, one entry each: every row of the
 * database's own catalogs that PostgreSQL did not create with it (oid 16384 and above), relations, types, constraints,
 * defaults, functions, triggers, rules, policies and large objects alike. Loading locks
 * {@link LOCKS_PER_CREATED_RELATION} entries for each relation it creates, one for each large object, and one for each
 * other object it creates ({@link CREATED_OBJECTS_SQL}).
 */
const DATABASE_SQL = `SELECT pg_catalog.pg_database_size(pg_catalog.current_database()) OPERATOR(pg_catalog.||) ' '
  OPERATOR(pg_catalog.||) (SELECT pg_catalog.sum((pg_catalog.xpath('/row/c/text()', pg_catalog.query_to_xml(
      pg_catalog.format('SELECT pg_catalog.count(*) AS c FROM pg_catalog.%I WHERE oid OPERATOR(pg_catalog.>=) 16384',
                        c.relname), false, true, '')))[1]::pg_catalog.text::pg_catalog.int8)
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
      AND c.relkind OPERATOR(pg_catalog.=) 'r' AND NOT c.relisshared
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid OPERATOR(pg_catalog.=) c.oid
                    AND a.attname OPERATOR(pg_catalog.=) 'oid' AND a.attnum OPERATOR(pg_catalog.>) 0))
  OPERATOR(pg_catalog.||) ' '
  OPERATOR(pg_catalog.||) ((SELECT pg_catalog.count(*) FROM pg_catalog.pg_class WHERE oid OPERATOR(pg_catalog.>=) 16384)
                           OPERATOR(pg_catalog.*) ${String(LOCKS_PER_CREATED_RELATION)}
                           OPERATOR(pg_catalog.+) (SELECT pg_catalog.count(*) FROM pg_catalog.pg_largeobject_metadata)
                           OPERATOR(pg_catalog.+) ${CREATED_OBJECTS_SQL})
  OPERATOR(pg_catalog.||) ' '
  OPERATOR(pg_catalog.||) pg_catalog.to_json(pg_catalog.current_database())::pg_catalog.text`;

/** The setting of a database that a copy back sets in the transaction that replaces it: the restored database's host. */
export const COPIED_FROM_SETTING = "pitrus.copied_from";

/** The restored database a copy back replaced the database connected to with, empty if none (COPIED_FROM_SETTING). */
const COPIED_FROM_SQL = `SELECT COALESCE((
  SELECT pg_catalog.substr(c, ${String(COPIED_FROM_SETTING.length + 2)})
  FROM pg_catalog.pg_db_role_setting s, pg_catalog.unnest(s.setconfig) AS c
  WHERE s.setrole OPERATOR(pg_catalog.=) 0
    AND s.setdatabase OPERATOR(pg_catalog.=) (SELECT d.oid FROM pg_catalog.pg_database d
                                             WHERE d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database())
    AND pg_catalog.starts_with(c, '${COPIED_FROM_SETTING}=')
  LIMIT 1), '')`;

/**
 * The roles the objects of the database connected to name, one per line: owners, roles granted rights, roles of its
 * policies and default rights, as the catalog of shared dependencies records them. The bootstrap superuser, whose
 * ownership it does not record, is the same in both instances.
 */
const ROLES_SQL = `SELECT DISTINCT r.rolname FROM pg_catalog.pg_shdepend d
  JOIN pg_catalog.pg_roles r ON r.oid OPERATOR(pg_catalog.=) d.refobjid
  WHERE d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_authid'::pg_catalog.regclass::pg_catalog.oid
    AND d.dbid OPERATOR(pg_catalog.=) (SELECT o.oid FROM pg_catalog.pg_database o
                                       WHERE o.datname OPERATOR(pg_catalog.=) pg_catalog.current_database())`;

/**
 * Shared by the check and the copy: the connections to both databases, the wait until they answer, the functions
 * that list what the copy would remove (`pitrus_inspect`), and what the copy refuses, which the check reports: the
 * release of pg_dump (`pitrus_read_dump`) and the versions of TimescaleDB (`pitrus_timescaledb`).
 */
const COPY_BACK_PRELUDE = sh`set -eu
export LC_ALL=C TZ=UTC PGCONNECT_TIMEOUT=10 PGAPPNAME=pitrus
# No password in clear: a rule of a restored database's pg_hba.conf (password, ldap, radius, pam) would otherwise
# receive it. SCRAM, md5 and trust stay. libpq 16 and later read this; earlier ones leave it.
export PGREQUIREAUTH='${REQUIRE_AUTH}'

# Run a command against one database or the other; pitrus_db names the database, template1 by default.
# The restored database is reached with the options of pitrus_guard_session (the network scripts), for the same
# reason: settings, search_path and login triggers of its catalog run nothing.
${GUARD_OPTIONS}restored_options="$PITRUS_GUARD -c event_triggers=off"
original_options=
on_restored() {
  PGHOST="$PITRUS_RESTORED_HOST" PGPORT="$PITRUS_RESTORED_PORT" PGUSER="$PITRUS_RESTORED_ACCOUNT" \
    PGPASSWORD="$PITRUS_RESTORED_PASSWORD" PGDATABASE="\${pitrus_db:-template1}" PGOPTIONS="$restored_options" "$@"
}
on_original() {
  PGHOST="$PITRUS_ORIGINAL_HOST" PGPORT="$PITRUS_ORIGINAL_PORT" PGUSER="$PITRUS_ORIGINAL_ACCOUNT" \
    PGPASSWORD="$PITRUS_ORIGINAL_PASSWORD" PGDATABASE="\${pitrus_db:-template1}" PGOPTIONS="$original_options" "$@"
}
query() {
  "$1" psql -X -q -At -v ON_ERROR_STOP=1 --no-password -c "$2"
}
wait_for() {
  waited=0
  until "$1" pg_isready -q -t 5 >/dev/null 2>&1; do
    if [ "$waited" -ge "\${PITRUS_WAIT_SECONDS:-300}" ]; then
      echo "The $2 database does not answer." >&2
      exit 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
}

wait_for on_restored restored
wait_for on_original original
pitrus_db=template1
if ! error=$(on_restored psql -X -q -At -c "SELECT 1" 2>&1 >/dev/null); then
  case $error in
    *'unrecognized configuration parameter "event_triggers"'*)
      restored_options=$PITRUS_GUARD
      number=$(query on_restored "SHOW server_version_num")
      if [ "$number" -ge 170000 ]; then
        echo "$error" >&2
        exit 1
      fi
      ;;
    *)
      echo "$error" >&2
      exit 1
      ;;
  esac
fi
work=$(mktemp -d /tmp/pitrus-copy-back.XXXXXX)
trap 'rm -rf "$work"' EXIT
cat >"$work/objects.sql" <<'PITRUS_SQL'
${OBJECTS_SQL}PITRUS_SQL

# The databases that take connections, one name a line, in the order of comm, into a file. Read, then sorted: in a
# pipe, a failure of psql would go unseen, and an empty list would read as a database with nothing.
databases() {
  pitrus_db=template1
  query "$1" "SELECT datname FROM pg_catalog.pg_database WHERE datallowconn AND NOT datistemplate" >"$work/raw"
  sort "$work/raw" >"$2"
}

# Lists, in $work, the databases of each side, those of both (common), and for each database of both the objects
# the copy removes from the original (removed-<n>, the n-th database of common); then the digest of it all, which
# changes with any of them. A database of both that a copy back from this restored database already replaced, and
# that still has exactly its objects, is marked copied (copied-<n>): the copy leaves it as it is, unless
# PITRUS_COPY_AGAIN is 1. Its rows are not compared: what was written in it since stays. The digest of a copy back
# that copies every database again (digest_again) counts no mark.
pitrus_inspect() {
  databases on_restored "$work/restored"
  databases on_original "$work/original"
  comm -12 "$work/restored" "$work/original" >"$work/common"
  {
    printf 'restored\n'
    cat "$work/restored"
    printf 'original\n'
    cat "$work/original"
  } >"$work/digest"
  cp "$work/digest" "$work/digest-again"
  n=0
  while IFS= read -r name; do
    n=$((n + 1))
    pitrus_db=$name
    on_restored psql -X -q -At -v ON_ERROR_STOP=1 --no-password -f "$work/objects.sql" >"$work/raw"
    sort "$work/raw" >"$work/objects-restored"
    on_original psql -X -q -At -v ON_ERROR_STOP=1 --no-password -f "$work/objects.sql" >"$work/raw"
    sort "$work/raw" >"$work/objects-original"
    comm -23 "$work/objects-original" "$work/objects-restored" >"$work/removed-$n"
    comm -13 "$work/objects-original" "$work/objects-restored" >"$work/added"
    copied_from=$(query on_original "${COPIED_FROM_SQL}")
    rm -f "$work/copied-$n"
    if [ "\${PITRUS_COPY_AGAIN:-0}" != 1 ] && [ "$copied_from" = "$PITRUS_RESTORED_HOST" ] &&
      [ ! -s "$work/removed-$n" ] && [ ! -s "$work/added" ]; then
      : >"$work/copied-$n"
      printf 'copied %s\n' "$name" >>"$work/digest"
    else
      printf 'database %s\n' "$name" >>"$work/digest"
      cat "$work/removed-$n" >>"$work/digest"
    fi
    printf 'database %s\n' "$name" >>"$work/digest-again"
    cat "$work/removed-$n" >>"$work/digest-again"
  done <"$work/common"
  digest=$(md5sum <"$work/digest" | cut -c1-32)
  digest_again=$(md5sum <"$work/digest-again" | cut -c1-32)
}

# The client sessions connected to the original, as JSON lines.
pitrus_sessions() {
  pitrus_db=template1
  query on_original "${SESSIONS_SQL}" >"$work/sessions"
}

# The versions of TimescaleDB of the database pitrus_db names, each empty if none: the one the restored database holds
# (held), the one the original's image creates (created) and the one the original holds (present). TimescaleDB loads a
# dump only into the version that wrote it, and a dump creates the extension without naming one: at the version the
# original's image creates. The session that loads it must not have loaded another one either: where the original holds
# TimescaleDB, its first statement loads the version the original holds, and the creation of another ends the session.
# timescaledb_refused is 1 when the copy refuses them. Called as a statement, never as a condition: there, a query
# that fails would not stop the script, and would read as a database without TimescaleDB.
pitrus_timescaledb() {
  timescaledb_refused=0
  created=
  present=
  held=$(query on_restored "${TIMESCALEDB_HELD_SQL}")
  if [ -z "$held" ]; then
    return 0
  fi
  created=$(query on_original "${TIMESCALEDB_CREATED_SQL}")
  present=$(query on_original "${TIMESCALEDB_HELD_SQL}")
  if [ "$held" != "$created" ] || { [ -n "$present" ] && [ "$present" != "$created" ]; }; then
    timescaledb_refused=1
  fi
}

${DUMP_CHECK}`;

/**
 * The check of a copy back: what {@link readCopyBackCheck} reads, one line of `pitrus-copy-back <word> <JSON>` each,
 * after the line `pitrus-copy-back end` that says the report is complete. It changes nothing. It runs on the image the
 * copy runs on, so that it sees the pg_dump the copy would run.
 */
export const COPY_BACK_CHECK = sh`${COPY_BACK_PRELUDE}
report() {
  printf '%s %s %s\n' '${COPY_BACK_REPORT}' "$1" "$2"
}
json_name() {
  PITRUS_NAME=$1 on_original psql -X -q -At -v ON_ERROR_STOP=1 --no-password <<'PITRUS_SQL'
\getenv name PITRUS_NAME
SELECT pg_catalog.to_json(:'name'::pg_catalog.text)
PITRUS_SQL
}

report start '"${COPY_BACK_REPORT}"'
pitrus_read_dump
if [ -n "$dump_needed" ]; then
  report dump "{\"release\":$(json_name "$dump_release"),\"needed\":$(json_name "$dump_needed")}"
fi
pitrus_inspect
comm -23 "$work/restored" "$work/original" | while IFS= read -r name; do
  report only-restored "$(pitrus_db=template1 json_name "$name")"
done
comm -13 "$work/restored" "$work/original" | while IFS= read -r name; do
  report only-original "$(pitrus_db=template1 json_name "$name")"
done
n=0
total=0
printed=0
: >"$work/roles-named"
while IFS= read -r name; do
  n=$((n + 1))
  pitrus_db=$name
  if [ -e "$work/copied-$n" ]; then
    report copied "$(json_name "$name")"
  fi
  query on_restored "${ROLES_SQL}" >>"$work/roles-named"
  read -r restored_bytes _ restored_locks json <<EOF
$(query on_restored "${DATABASE_SQL}")
EOF
  read -r original_bytes original_locks _ json <<EOF
$(query on_original "${DATABASE_SQL}")
EOF
  report database "{\"name\":$json,\"restoredBytes\":$restored_bytes,\"originalBytes\":$original_bytes,\"loadLocks\":$restored_locks,\"removalLocks\":$original_locks}"
  pitrus_timescaledb
  if [ "$timescaledb_refused" = 1 ]; then
    report timescaledb "{\"database\":$json,\"restored\":$(json_name "$held"),\"original\":$(json_name "$present"),\"created\":$(json_name "$created")}"
  fi
  count=$(wc -l <"$work/removed-$n" | tr -d ' ')
  total=$((total + count))
  room=$((${String(PRINTED_REMOVED_OBJECTS)} - printed))
  if [ "$room" -gt 0 ] && [ "$count" -gt 0 ]; then
    head -n "$room" "$work/removed-$n" | while IFS= read -r object; do
      report removed "[$json,$object]"
    done
    printed=$((printed + (count < room ? count : room)))
  fi
done <"$work/common"
report removed-count "$total"
report digest "\"$digest\""
report digest-again "\"$digest_again\""
# The roles the restored databases' objects name that the original does not have: the copy could not grant to them.
pitrus_db=template1
sort -u "$work/roles-named" >"$work/raw"
query on_original "SELECT rolname FROM pg_catalog.pg_roles" >"$work/roles-original"
sort "$work/roles-original" >"$work/roles"
comm -23 "$work/raw" "$work/roles" | head -n ${String(PRINTED_ROLES)} | while IFS= read -r role; do
  report missing-role "$(json_name "$role")"
done
pitrus_sessions
report session-count "$(wc -l <"$work/sessions" | tr -d ' ')"
head -n ${String(PRINTED_SESSIONS)} "$work/sessions" | while IFS= read -r session; do
  report session "$session"
done
pitrus_db=template1
report settings "$(query on_original "${SETTINGS_SQL}")"
free=$(df -P -k "$PITRUS_WORK_PATH" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { printf "%.0f", $4 * 1024 }')
report space "{\"free\":\${free:-null}}"
report end '"${COPY_BACK_REPORT}"'
`;

/**
 * The copy back: it checks again that no client is connected to the original and that what it removes is what the
 * person confirmed, and that TimescaleDB, where a restored database holds it, is of the version the original's image
 * creates on both sides, then replaces each database of the original in one transaction, but those a copy back from this restored
 * database already replaced, unless PITRUS_COPY_AGAIN is 1. A database it could not copy is left as it was, and the
 * copy stops there: exit 1; exit 3 when the transaction's COMMIT was sent and its outcome is unknown, which a new check
 * tells apart. Once every database holds its copy, it ends TimescaleDB's restore where the extension came with it,
 * then removes the settings that let it resume, and exits 1 if it cannot: a new copy back leaves the databases as they
 * are, and does both.
 */
export const COPY_BACK = sh`${COPY_BACK_PRELUDE}
pitrus_check_dump

pitrus_inspect
if [ "\${PITRUS_COPY_AGAIN:-0}" = 1 ]; then
  digest=$digest_again
fi
if [ "$digest" != "$PITRUS_EXPECTED_DIGEST" ]; then
  echo "Refused: the databases, or the objects the copy back removes from them, changed since the check; nothing was changed. Check the copy back again." >&2
  exit 1
fi
pitrus_sessions
sessions=$(wc -l <"$work/sessions" | tr -d ' ')
if [ "$sessions" -gt 0 ]; then
  echo "Refused: $sessions client sessions are connected to the original; nothing was changed. Stop the applications that use it, then copy back again." >&2
  exit 1
fi

# Each database to copy whose restored copy holds TimescaleDB is checked again before anything changes, and loaded in
# TimescaleDB's restoring mode (timescaledb-<n>), without its loader where the original holds it too
# (timescaledb-loaded-<n>).
n=0
while IFS= read -r name; do
  n=$((n + 1))
  rm -f "$work/timescaledb-$n" "$work/timescaledb-loaded-$n"
  if [ -e "$work/copied-$n" ]; then
    continue
  fi
  pitrus_db=$name
  pitrus_timescaledb
  if [ -z "$held" ]; then
    continue
  fi
  if [ -z "$created" ]; then
    echo "Refused: database $name of the restored database holds TimescaleDB $held, which the original's image does not hold; nothing was changed." >&2
    exit 1
  fi
  if [ "$timescaledb_refused" = 1 ]; then
    echo "Refused: database $name holds TimescaleDB $held in the restored database\${present:+ and $present in the original}, but the copy creates it at $created, the version the original's image creates: TimescaleDB loads a dump only into the version that wrote it, and a session loads only one of its versions; nothing was changed. Update TimescaleDB to $created where it is older (${TIMESCALEDB_UPDATE_SQL}, as the first statement of a new session), or, if the restored database's is the later, give the original an image that creates it; then check the copy back again." >&2
    exit 1
  fi
  : >"$work/timescaledb-$n"
  if [ -n "$present" ]; then
    : >"$work/timescaledb-loaded-$n"
  fi
done <"$work/common"

# No timeout of the original's settings stops the copy of a large database; a lock the removal waits for, it gives up.
version=$(query on_original "SHOW server_version_num")
original_options="-c statement_timeout=0 -c idle_in_transaction_session_timeout=0"
if [ "$version" -ge 170000 ]; then
  original_options="$original_options -c transaction_timeout=0"
fi
cat >"$work/wipe.sql" <<'PITRUS_SQL'
${WIPE_SQL}PITRUS_SQL
cat >"$work/public.sql" <<'PITRUS_SQL'
${PUBLIC_SCHEMA_SQL}PITRUS_SQL
cat >"$work/restoring.sql" <<'PITRUS_SQL'
${TIMESCALEDB_RESTORING_SQL}PITRUS_SQL
cat >"$work/loaded.sql" <<'PITRUS_SQL'
${TIMESCALEDB_LOADED_SQL}PITRUS_SQL
# For each database, one transaction: BEGIN, the setting that says where its content comes from, the removal,
# public, TimescaleDB's restoring mode for this session where the restored database holds it, its loader kept out
# where the original held it, then the restored database's archive, which pg_restore turns into SQL inside a
# transaction of its own: its BEGIN is only a warning in ours, and its COMMIT, the only one, comes once it has read
# the whole archive. A dump cut short leaves psql at the end of its input without COMMIT: the server rolls the
# transaction back as psql disconnects. The archive, unlike the plain dump, puts no COMMIT of its own around large objects. psql writes its
# errors tersely: never a line of the data it was loading.
n=0
while IFS= read -r name; do
  n=$((n + 1))
  if [ -e "$work/copied-$n" ]; then
    echo "Database $name was already copied back from this restored database: left as it is."
    continue
  fi
  pitrus_db=$name
  public=$(query on_restored "SELECT pg_catalog.count(*) FROM pg_catalog.pg_namespace WHERE nspname OPERATOR(pg_catalog.=) 'public'")
  rm -f "$work/sent" "$work/dump-failed"
  if {
    printf '\\getenv pitrus_copied_from PITRUS_RESTORED_HOST\nBEGIN;\n'
    printf 'ALTER DATABASE :"DBNAME" SET ${COPIED_FROM_SETTING} = :%s;\n' "'pitrus_copied_from'"
    cat "$work/wipe.sql" || :
    if [ "$public" = 1 ]; then cat "$work/public.sql" || :; fi
    if [ -e "$work/timescaledb-$n" ]; then cat "$work/restoring.sql" || :; fi
    if [ -e "$work/timescaledb-loaded-$n" ]; then cat "$work/loaded.sql" || :; fi
    if { on_restored pg_dump --format=custom --compress=0 --no-subscriptions --no-password || : >"$work/dump-failed"; } |
      pg_restore --clean --if-exists --single-transaction --file=-; then
      : >"$work/sent"
    fi
  } | on_original psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse --no-password >/dev/null 2>"$work/error"; then
    load=0
  else
    load=$?
  fi
  if [ "$load" -eq 0 ] && [ -e "$work/sent" ] && [ ! -e "$work/dump-failed" ]; then
    echo "Database $name copied back."
    continue
  fi
  cat "$work/error" >&2
  if grep -q "out of shared memory" "$work/error"; then
    echo "The lock table of the original is too small for the copy back of database $name: raise max_locks_per_transaction in its start-up settings, restart it, then copy back again." >&2
  fi
  if [ -e "$work/sent" ] && [ "$load" -ne 3 ]; then
    # The COMMIT was sent, and either the connection to the original ended or pg_dump failed: it may or may not have
    # been applied. psql exits with 3 only on an error of the SQL, which rolls the transaction back.
    echo "The copy back of database $name ended without a clear outcome: whether it was applied is unknown. Check the copy back again: it shows the databases already copied back." >&2
    exit 3
  fi
  echo "The copy back of database $name failed: nothing of it was changed in the original. Check the copy back again: it shows the databases already copied back." >&2
  exit 1
done <"$work/common"

# Every database holds its copy. Where TimescaleDB came with it, its restore ends; then the setting that let an
# interrupted copy back resume is no longer needed. One that stays would let a later copy back from this restored
# database skip its database: the job fails instead, and a new copy back, which leaves the databases as they are, ends
# their restore and removes it.
cat >"$work/end-restore.sql" <<'PITRUS_SQL'
${TIMESCALEDB_END_RESTORE_SQL}PITRUS_SQL
n=0
left=0
while IFS= read -r name; do
  n=$((n + 1))
  pitrus_db=$name
  if ! on_original psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse --no-password -f "$work/end-restore.sql" \
    >/dev/null 2>"$work/error"; then
    cat "$work/error" >&2
    echo "TimescaleDB's restore did not end in database $name: the setting ${COPIED_FROM_SETTING} stays." >&2
    left=$((left + 1))
    continue
  fi
  if ! printf 'ALTER DATABASE :"DBNAME" RESET ${COPIED_FROM_SETTING};\n' |
    on_original psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse --no-password >/dev/null 2>"$work/error"; then
    cat "$work/error" >&2
    echo "The setting ${COPIED_FROM_SETTING} of database $name stays." >&2
    left=$((left + 1))
  fi
done <"$work/common"
if [ "$left" -gt 0 ]; then
  echo "Every database was copied back, but $left kept the setting that lets a copy back resume: copy back again, which leaves them as they are and removes it." >&2
  exit 1
fi
`;

/**
 * Removes from each database of the original the setting a copy back from this restored database left
 * (COPIED_FROM_SETTING), when a copy back that stopped part way is abandoned: a later copy back from it then copies
 * every database again. Where TimescaleDB came with the copy, its restore ends first. It needs only the original, and
 * leaves a setting another restored database wrote.
 */
export const COPY_BACK_MARKS_CLEARED = sh`set -eu
export LC_ALL=C TZ=UTC PGCONNECT_TIMEOUT=10 PGAPPNAME=pitrus
export PGREQUIREAUTH='${REQUIRE_AUTH}'
on_original() {
  PGHOST="$PITRUS_ORIGINAL_HOST" PGPORT="$PITRUS_ORIGINAL_PORT" PGUSER="$PITRUS_ORIGINAL_ACCOUNT" \
    PGPASSWORD="$PITRUS_ORIGINAL_PASSWORD" PGDATABASE="\${pitrus_db:-template1}" "$@"
}
query() {
  on_original psql -X -q -At -v ON_ERROR_STOP=1 --no-password -c "$1"
}
waited=0
until on_original pg_isready -q -t 5 >/dev/null 2>&1; do
  if [ "$waited" -ge "\${PITRUS_WAIT_SECONDS:-300}" ]; then
    echo "The original database does not answer." >&2
    exit 1
  fi
  sleep 2
  waited=$((waited + 2))
done
work=$(mktemp -d /tmp/pitrus-copy-back.XXXXXX)
trap 'rm -rf "$work"' EXIT
cat >"$work/end-restore.sql" <<'PITRUS_SQL'
${TIMESCALEDB_END_RESTORE_SQL}PITRUS_SQL
pitrus_db=template1
query "SELECT datname FROM pg_catalog.pg_database WHERE datallowconn AND NOT datistemplate" >"$work/databases"
while IFS= read -r name; do
  pitrus_db=$name
  copied_from=$(query "${COPIED_FROM_SQL}")
  if [ "$copied_from" = "$PITRUS_RESTORED_HOST" ]; then
    on_original psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse --no-password -f "$work/end-restore.sql" >/dev/null
    printf 'ALTER DATABASE :"DBNAME" RESET ${COPIED_FROM_SETTING};\n' |
      on_original psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse --no-password >/dev/null
    echo "Database $name: the setting of the copy back removed."
  fi
done <"$work/databases"
`;

function prefixedAccess(prefix: string, access: DatabaseAccess): TaskVariable[] {
  return [
    { name: `${prefix}_HOST`, value: access.host },
    { name: `${prefix}_PORT`, value: String(access.port) },
    { name: `${prefix}_ACCOUNT`, value: access.account },
    { name: `${prefix}_PASSWORD`, value: access.password },
  ];
}

function bothAccesses(restored: DatabaseAccess, original: DatabaseAccess): TaskVariable[] {
  return [...prefixedAccess("PITRUS_RESTORED", restored), ...prefixedAccess("PITRUS_ORIGINAL", original)];
}

/** The task of the check, on the image of the database, with the job's work volume, whose free space it reads. */
export function copyBackCheckTask(restored: DatabaseAccess, original: DatabaseAccess, workPath: string): JobTask {
  return {
    name: COPY_BACK_CHECK_TASK,
    image: "database",
    script: COPY_BACK_CHECK,
    variables: [...bothAccesses(restored, original), { name: "PITRUS_WORK_PATH", value: workPath }],
    network: true,
    after: [],
    workPath,
  };
}

/** The task of the copy, on the image of the database, whose pg_dump and psql match its version. */
export function copyBackTasks(
  restored: DatabaseAccess,
  original: DatabaseAccess,
  expected: CopyBackExpectation,
): JobTask[] {
  if (!/^[0-9a-f]{32}$/u.test(expected.removedDigest)) {
    throw new Error("The digest of the objects removed is not one the check of a copy back writes.");
  }
  return [
    {
      name: "copy-back",
      image: "database",
      script: COPY_BACK,
      variables: [
        ...bothAccesses(restored, original),
        { name: "PITRUS_EXPECTED_DIGEST", value: expected.removedDigest },
        { name: "PITRUS_COPY_AGAIN", value: expected.copyAgain === true ? "1" : "0" },
      ],
      network: true,
      after: [],
    },
  ];
}

/** The task that removes what a copy back left to resume by, when it is abandoned ({@link COPY_BACK_MARKS_CLEARED}). */
export function copyBackMarksClearedTasks(restoredHost: string, original: DatabaseAccess): JobTask[] {
  return [
    {
      name: "copy-back-marks-cleared",
      image: "database",
      script: COPY_BACK_MARKS_CLEARED,
      variables: [
        ...prefixedAccess("PITRUS_ORIGINAL", original),
        { name: "PITRUS_RESTORED_HOST", value: restoredHost },
      ],
      network: true,
      after: [],
    },
  ];
}

/**
 * The margin of the rule of locks over the entries the check counts for the copy of a database, what it removes and
 * what it loads: a fifth, and 64 entries for the catalogs the copy writes and the few objects below oid 16384 it may
 * remove (the schema public, a large object given a low oid). On the schemas of docs/adr/0029, the count fell short of
 * the distinct entries the copy held by 3 at most; it counts some objects twice, such as a relation's three rows of
 * pg_locks for two entries, and refuses copies back the lock table holds, up to twice as large for tables.
 */
export const LOCK_MARGIN = { factor: 1.2, entries: 64 } as const;

/** The least margin of space the copy back keeps, besides the copy and the log: 1 GiB. */
export const SPACE_MARGIN_BYTES = 1024 ** 3;

interface DatabaseLine {
  readonly name: string;
  readonly restoredBytes: number;
  readonly originalBytes: number;
  readonly loadLocks: number;
  readonly removalLocks: number;
}

interface SettingsLine {
  readonly lockTable: number;
  readonly walSize: number;
  readonly slotKeep: number | null;
}

function count(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new UnreadableCheckError(`The check reports no valid ${what}.`);
  }
  return value;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string") throw new UnreadableCheckError(`The check reports no valid ${what}.`);
  return value;
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new UnreadableCheckError(`The check reports no valid ${what}.`);
  }
  return value as Record<string, unknown>;
}

/**
 * Reads the report of {@link COPY_BACK_CHECK} from the task's output, the last complete one, and applies the rules of
 * the copy back to it: the lock table holds, for the database whose copy locks the most, the entries the copy locks
 * (removing what the original holds, then loading the restored copy, in one transaction), with {@link LOCK_MARGIN};
 * the space free holds the largest database of the copy (its old content is freed only when its transaction ends),
 * the log the copy back writes ({@link COPY_BACK_LOG_PER_BYTE} per byte copied), at most what the settings of the
 * original keep, and a margin, a tenth of the copy but at least {@link SPACE_MARGIN_BYTES}. What the copy refuses
 * whatever the databases hold comes as the script found it: the release of pg_dump, the versions of TimescaleDB.
 *
 * @throws {@link UnreadableCheckError} If the output holds no complete report, or one that does not read.
 */
export function readCopyBackCheck(output: readonly string[]): CopyBackCheck {
  const lines = output.flatMap((chunk) => chunk.split("\n")).map((line) => line.replace(/\r$/u, ""));
  const end = lines.findLastIndex((line) => line === `${COPY_BACK_REPORT} end "${COPY_BACK_REPORT}"`);
  const start = lines.findLastIndex(
    (line, index) => index < end && line === `${COPY_BACK_REPORT} start "${COPY_BACK_REPORT}"`,
  );
  if (end < 0 || start < 0) throw new UnreadableCheckError();
  const databases: DatabaseLine[] = [];
  const onlyRestored: string[] = [];
  const onlyOriginal: string[] = [];
  const alreadyCopied: string[] = [];
  const missingRoles: string[] = [];
  const removed: RemovedObject[] = [];
  const sessions: ConnectedSession[] = [];
  let removedCount: number | undefined;
  let outdatedTool: OutdatedTool | undefined;
  const addOnDatabases: AddOnDatabase[] = [];
  let created = "";
  let digest: string | undefined;
  let digestAgain: string | undefined;
  let settings: SettingsLine | undefined;
  let free: number | undefined;
  let space = false;
  for (const line of lines.slice(start + 1, end)) {
    const match = /^pitrus-copy-back ([a-z-]+) (.*)$/u.exec(line);
    if (match === null) continue;
    const [, word = "", json = ""] = match;
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      throw new UnreadableCheckError(`The check's line ${word} does not read.`);
    }
    switch (word) {
      case "only-restored":
        onlyRestored.push(text(value, "database name"));
        break;
      case "only-original":
        onlyOriginal.push(text(value, "database name"));
        break;
      case "copied":
        alreadyCopied.push(text(value, "database name"));
        break;
      case "database": {
        const item = record(value, "database");
        databases.push({
          name: text(item.name, "database name"),
          restoredBytes: count(item.restoredBytes, "size"),
          originalBytes: count(item.originalBytes, "size"),
          loadLocks: count(item.loadLocks, "count of locks"),
          removalLocks: count(item.removalLocks, "count of locks"),
        });
        break;
      }
      case "removed": {
        if (!Array.isArray(value) || value.length !== 3) throw new UnreadableCheckError("An object removed is unread.");
        const [database, kind, name] = value as unknown[];
        removed.push({
          database: text(database, "database name"),
          kind: text(kind, "kind of object"),
          name: text(name, "object name"),
        });
        break;
      }
      case "removed-count":
        removedCount = count(value, "count of objects removed");
        break;
      case "digest":
        digest = text(value, "digest");
        break;
      case "digest-again":
        digestAgain = text(value, "digest");
        break;
      case "missing-role":
        missingRoles.push(text(value, "role name"));
        break;
      case "dump": {
        const item = record(value, "release of pg_dump");
        outdatedTool = {
          name: "pg_dump",
          release: text(item.release, "release of pg_dump"),
          needed: text(item.needed, "release of pg_dump"),
        };
        break;
      }
      case "timescaledb": {
        const item = record(value, "version of TimescaleDB");
        const held = text(item.original, "version of TimescaleDB");
        addOnDatabases.push({
          name: text(item.database, "database name"),
          restored: text(item.restored, "version of TimescaleDB"),
          ...(held === "" ? {} : { original: held }),
        });
        // The original's image creates one version, whatever the database.
        created = text(item.created, "version of TimescaleDB");
        break;
      }
      case "session": {
        const item = record(value, "session");
        sessions.push({
          database: text(item.database, "session database"),
          account: text(item.account, "session account"),
          application: text(item.application, "session application"),
          client: text(item.client, "session client"),
        });
        break;
      }
      case "settings": {
        const item = record(value, "settings");
        settings = {
          lockTable: count(item.lockTable, "lock table"),
          walSize: count(item.walSize, "log size"),
          slotKeep: item.slotKeep === null ? null : count(item.slotKeep, "log kept for the slot"),
        };
        break;
      }
      case "space": {
        const item = record(value, "space");
        space = true;
        free = item.free === null ? undefined : count(item.free, "free space");
        break;
      }
      default:
        break;
    }
  }
  if (
    removedCount === undefined ||
    digest === undefined ||
    digestAgain === undefined ||
    settings === undefined ||
    !space
  ) {
    throw new UnreadableCheckError("The check's report misses a part.");
  }
  const copied: CopiedDatabase[] = databases.map(({ name, restoredBytes, originalBytes }) => ({
    name,
    restoredBytes,
    originalBytes,
  }));
  const copyBytes = databases.reduce((sum, database) => sum + database.restoredBytes, 0);
  const largest = databases.reduce((most, database) => Math.max(most, database.restoredBytes), 0);
  const logBoundBytes = settings.slotKeep === null ? undefined : settings.slotKeep + settings.walSize;
  const logWritten = Math.ceil(copyBytes * COPY_BACK_LOG_PER_BYTE);
  const logBytes = logBoundBytes === undefined ? logWritten : Math.min(logWritten, logBoundBytes);
  const margin = Math.max(SPACE_MARGIN_BYTES, Math.ceil(copyBytes / 10));
  return {
    databases: copied,
    alreadyCopied,
    onlyRestored,
    onlyOriginal,
    removed,
    removedCount,
    removedDigest: digest,
    copyAgainDigest: digestAgain,
    missingRoles,
    ...(outdatedTool === undefined ? {} : { outdatedTool }),
    ...(addOnDatabases.length === 0
      ? {}
      : {
          addOnVersions: {
            name: "TimescaleDB",
            ...(created === "" ? {} : { created }),
            update: TIMESCALEDB_UPDATE_SQL,
            databases: addOnDatabases,
          },
        }),
    sessions,
    space: { ...(free === undefined ? {} : { freeBytes: free }), neededBytes: largest + logBytes + margin },
    locks: {
      needed:
        Math.ceil(LOCK_MARGIN.factor * databases.reduce((most, d) => Math.max(most, d.loadLocks + d.removalLocks), 0)) +
        LOCK_MARGIN.entries,
      available: settings.lockTable,
    },
    ...(logBoundBytes === undefined ? {} : { logBoundBytes }),
  };
}
