#!/bin/sh
# Streams one source database's WAL into the spool through a replication slot
# named walback, compressed, flushed as it arrives. Docker restarts it if it stops.
set -eu

dir="/spool/$SOURCE/wal"
mkdir -p "$dir"
export PGPASSWORD="$WALBACK_REPLICATION_PASSWORD"

pg_receivewal -h "$HOST" -U walback -S walback --create-slot --if-not-exists
echo "source $SOURCE: streaming WAL into $dir with $(pg_receivewal --version)"
exec pg_receivewal -h "$HOST" -U walback -S walback -D "$dir" --synchronous --compress=gzip
