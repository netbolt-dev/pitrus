#!/bin/sh
# One-shot job: on each source database, creates the replication role Walback
# would use and the table the writer fills, then checks that the role can open
# a replication connection. Safe to run again.
set -eu

for v in $SOURCES; do
  eval "host=\$SRC${v}_HOST user=\$SRC${v}_USER password=\$SRC${v}_PASSWORD db=\$SRC${v}_DB"

  # A database that has just been redeployed takes a moment to answer under its name.
  tries=0
  until pg_isready -q -h "$host" -U "$user" -d "$db"; do
    tries=$((tries + 1))
    [ "$tries" -ge 60 ] && { echo "source $v: $host does not answer"; exit 1; }
    sleep 2
  done
  echo "source $v: replication role and ticks table"
  PGPASSWORD="$password" psql -X -q -v ON_ERROR_STOP=1 -v pw="$WALBACK_REPLICATION_PASSWORD" \
    -h "$host" -U "$user" -d "$db" <<'SQL'
SELECT 'CREATE ROLE walback LOGIN REPLICATION' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'walback')\gexec
ALTER ROLE walback WITH LOGIN REPLICATION PASSWORD :'pw';
CREATE TABLE IF NOT EXISTS ticks (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT clock_timestamp());
SQL

  echo "source $v: replication connection as walback"
  PGPASSWORD="$WALBACK_REPLICATION_PASSWORD" psql -X \
    "host=$host user=walback dbname=$db replication=database" -c "IDENTIFY_SYSTEM;"
done

echo "setup done"
