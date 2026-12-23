#!/bin/sh
# Takes the base backups of each source database, chain by chain. A chain is a
# full backup followed, from 17 on, by an incremental one every
# $INCREMENTAL_EVERY seconds; a new chain starts every $FULL_EVERY seconds.
# Each chain has its own age key pair, made before its full backup: the private
# key is sealed with the master public key ($MASTER_RECIPIENT) as key.age and
# forgotten, only the chain's public key stays (recipient), for upload.sh.
# Layout: /spool/<version>/chains/<chain>/{key.age,recipient,base/<name>.tar.gz}.
set -eu
export PGPASSWORD="$WALBACK_REPLICATION_PASSWORD"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq --no-install-recommends age >/dev/null
echo "backups with $(pg_basebackup --version), age $(age --version)"

# new_chain <version>: makes the chain's key pair and prints the chain's name.
new_chain() {
  chain=$(date -u +%Y%m%dT%H%M%SZ)
  dir="/spool/$1/chains/$chain"
  mkdir -p "$dir/base" || return 1
  identity=$(age-keygen 2>/dev/null) || return 1
  printf '%s\n' "$identity" | age -r "$MASTER_RECIPIENT" -o "$dir/key.age" || return 1
  printf '%s\n' "$identity" | age-keygen -y > "$dir/recipient.tmp" || return 1
  identity=""
  # The recipient file comes last: upload.sh only takes chains that have one.
  mv "$dir/recipient.tmp" "$dir/recipient" || return 1
  echo "$chain"
}

# backup <version> <host> <chain> <full|incr>
backup() {
  v=$1 host=$2 chain=$3 kind=$4
  name="$(date -u +%Y%m%dT%H%M%SZ)-$kind"
  base="/spool/$v/chains/$chain/base" work="/spool/$v/work"
  mkdir -p "$base" "$work"
  set -- -h "$host" -U walback -D "$work/$name" -Fp -X stream -c fast -l "walback $name"
  if [ "$kind" = incr ]; then
    set -- "$@" --incremental="$(ls "$base"/*.manifest | tail -n 1)"
  fi
  pg_basebackup "$@" || { rm -rf "${work:?}/$name"; return 1; }
  cp "$work/$name/backup_manifest" "$work/$name.manifest" || return 1
  tar -C "$work" -czf "$work/$name.tar.gz" "$name" || return 1
  mv "$work/$name.tar.gz" "$work/$name.manifest" "$base/" || return 1
  rm -rf "${work:?}/$name"
  echo "source $v, chain $chain: $kind backup $name ($(du -h "$base/$name.tar.gz" | cut -f1))"
}

# start_chain <version> <host>
start_chain() {
  chain=$(new_chain "$1") || return 1
  echo "source $1: new chain $chain, its private key sealed with the master key"
  backup "$1" "$2" "$chain" full
}

current_chain() { ls "/spool/$1/chains" 2>/dev/null | tail -n 1; }
has_full() { ls "/spool/$1/chains/$2/base/"*-full.manifest >/dev/null 2>&1; }

# Leave the WAL streams time to start, so that no WAL falls between the end of
# a full backup and the start of the stream.
sleep 15

while true; do
  for v in $SOURCES; do
    eval "host=\$SRC${v}_HOST"
    chain=$(current_chain "$v")
    if [ -z "$chain" ] || ! has_full "$v" "$chain" \
      || [ $(($(date +%s) - $(stat -c %Y "/spool/$v/chains/$chain/recipient"))) -ge "$FULL_EVERY" ]; then
      start_chain "$v" "$host" || echo "source $v: new chain failed"
    elif [ "$v" -ge 17 ]; then
      backup "$v" "$host" "$chain" incr || echo "source $v: incremental backup failed"
    fi
  done
  sleep "$INCREMENTAL_EVERY"
done
