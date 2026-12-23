#!/bin/sh
# Restore, check. Once the restored database has started: is it open for
# writes, and does it hold exactly the source's rows written up to $TARGET_TIME?
set -u
export PGPASSWORD="$DB_PASSWORD" PGUSER="$DB_USER" PGDATABASE="$DB_NAME" PGCONNECT_TIMEOUT=5

ask() { psql -X -At -h "$1" -c "$2"; }

state=""
for attempt in $(seq 1 90); do
  state=$(ask "$RESTORED_HOST" "SELECT pg_is_in_recovery()" 2>/dev/null) && [ "$state" = f ] && break
  sleep 2
done
echo "restored: in recovery: ${state:-no answer}"

restored=$(ask "$RESTORED_HOST" "SELECT count(*) FROM ticks")
last=$(ask "$RESTORED_HOST" "SELECT max(at) FROM ticks")
expected=$(ask "$SOURCE_HOST" "SELECT count(*) FROM ticks WHERE at <= '$TARGET_TIME'")
next=$(ask "$SOURCE_HOST" "SELECT min(at) FROM ticks WHERE at > '$TARGET_TIME'")
echo "restored: $restored rows, last written at $last"
echo "source:   $expected rows written up to $TARGET_TIME, next one at $next"
if [ "$restored" = "$expected" ]; then
  echo "verdict: match"
else
  echo "verdict: differ by $((restored - expected)) rows"
fi
