#!/bin/sh
# Writes one timestamped row per second into each source database, so that a
# restore to a chosen minute can be checked row by row.
set -u

rounds=0
while true; do
  for v in $SOURCES; do
    eval "host=\$SRC${v}_HOST user=\$SRC${v}_USER password=\$SRC${v}_PASSWORD db=\$SRC${v}_DB"
    PGPASSWORD="$password" psql -X -q -h "$host" -U "$user" -d "$db" \
      -c "INSERT INTO ticks DEFAULT VALUES;" >/dev/null || echo "source $v: write failed"
  done
  rounds=$((rounds + 1))
  if [ $((rounds % 60)) -eq 0 ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $rounds rounds written"
  fi
  sleep 1
done
