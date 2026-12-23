#!/bin/sh
# Restore, second job, on the restored database's own image (same PostgreSQL
# version, same postgres user). Turns what fetch.sh downloaded into the data
# directory, at the root of the volume: combines the backup chain, puts the WAL
# in pg_wal and asks for a recovery to $TARGET_TIME. The database replays the
# WAL itself on its first start.
set -eu

work=/volume/.walback

if [ -e /volume/PG_VERSION ]; then
  echo "refused: the volume already holds a database"
  exit 1
fi

mkdir -p "$work/extract"
set --
for archive in $(ls "$work/base" | sort); do
  tar -C "$work/extract" -xzf "$work/base/$archive"
  set -- "$@" "$work/extract/${archive%.tar.gz}"
done
echo "backup chain: $(for dir in "$@"; do basename "$dir"; done | tr '\n' ' ')"

# pg_combinebackup wants an empty output directory, and the volume holds
# .walback: build in .walback/pgdata, then move it up (same volume, no copy).
if [ $# -eq 1 ]; then
  mv "$1" "$work/pgdata"
else
  pg_combinebackup -o "$work/pgdata" "$@"
fi
mv "$work/pgdata"/* /volume/

# Finished WAL segments.
for file in "$work/wal"/*.gz; do
  [ -e "$file" ] || continue
  gzip -dc "$file" > "/volume/pg_wal/$(basename "$file" .gz)"
done

# The segment being written when the agent last copied it: what reached S3 is
# the start of a gzip stream. Decompress what is there and pad it to a full
# segment, as an uncompressed .partial file of pg_receivewal looks.
size=$(pg_controldata /volume | awk -F: '/Bytes per WAL segment/ { gsub(/ /, "", $2); print $2 }')
for file in "$work/wal"/*.gz.partial; do
  [ -e "$file" ] || continue
  segment=$(basename "$file" .gz.partial)
  [ -e "$work/wal/$segment.gz" ] && continue
  gzip -dc "$file" > "/volume/pg_wal/$segment" 2>/dev/null || true
  echo "segment being written: $segment, $(stat -c %s "/volume/pg_wal/$segment") bytes received"
  truncate -s "$size" "/volume/pg_wal/$segment"
done

# Every segment is already in pg_wal, which recovery reads when restore_command
# finds nothing: restore_command only has to fail.
cat >> /volume/postgresql.auto.conf <<EOF

# Restore to $TARGET_TIME by the Walback prototype
restore_command = 'false'
recovery_target_time = '$TARGET_TIME'
recovery_target_action = 'promote'
EOF
touch /volume/recovery.signal

rm -rf "$work"
chown -R postgres:postgres /volume
chmod 700 /volume
echo "prepared: data directory ready for a recovery to $TARGET_TIME"
