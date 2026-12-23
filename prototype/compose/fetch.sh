#!/bin/sh
# Restore, first job. Downloads from S3 and decrypts, into the restored
# database's volume (under .walback/, removed by prepare.sh), what a restore
# needs: the backups of chain $CHAIN started before $CHAIN_BEFORE, and the WAL
# encrypted with the keys of the chains in $CHAINS (that chain and the next one).
# $CHAIN_IDENTITIES holds those chains' private keys, opened by the interface
# with the master key; the master key itself never comes here.
set -eu
apk add --no-cache -q age >/dev/null

remote=":s3:$S3_BUCKET/$S3_PREFIX/$SOURCE"
work=/volume/.walback
identities=/tmp/identities  # in the container, gone with it

if [ -e /volume/PG_VERSION ]; then
  echo "refused: the volume already holds a database"
  exit 1
fi
rm -rf "$work"
mkdir -p "$work/base" "$work/wal" "$work/encrypted"
(umask 077 && printf '%s\n' $CHAIN_IDENTITIES > "$identities")

# Backups are named <start time>-full|incr.tar.gz.age, and the times sort as text.
backups=$(rclone lsf "$remote/chains/$CHAIN/base" --include "*.tar.gz.age" $S3_EXTRA_FLAGS | sort \
  | awk -v t="$CHAIN_BEFORE" '$0 < t')
case "$(echo "$backups" | head -n 1)" in
  *-full.tar.gz.age) ;;
  *) echo "chain $CHAIN has no full backup started before $CHAIN_BEFORE"; exit 1 ;;
esac
for backup in $backups; do
  rclone copyto "$remote/chains/$CHAIN/base/$backup" "$work/encrypted/$backup" $S3_EXTRA_FLAGS
  age -d -i "$identities" -o "$work/base/${backup%.age}" "$work/encrypted/$backup"
  rm "$work/encrypted/$backup"
  echo "fetched and decrypted backup $backup of chain $CHAIN"
done

# Oldest chain first: a newer copy of the segment being written replaces an older one.
for chain in $CHAINS; do
  rclone copy "$remote/wal" "$work/encrypted" --include "*.$chain.age" $S3_EXTRA_FLAGS
  for file in "$work/encrypted"/*; do
    [ -e "$file" ] || continue
    name=$(basename "$file" ".$chain.age")
    age -d -i "$identities" -o "$work/wal/$name" "$file"
    rm "$file"
  done
done
rm -f "$identities"
echo "fetched and decrypted $(ls "$work/wal" | wc -l) WAL files"
