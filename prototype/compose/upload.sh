#!/bin/sh
# Encrypts the spool and copies it to S3 every $UPLOAD_EVERY seconds. Backups go
# encrypted with their chain's public key, WAL with the current chain's, and the
# sealed chain keys as they are: only ciphertext leaves the server, and this
# container never holds a private key. The segment being written is encrypted
# again, from a fresh read, each time it has grown.
# Bucket layout under $S3_PREFIX/<version>/:
#   chains/<chain>/key.age, chains/<chain>/base/<name>.tar.gz.age,
#   wal/<segment file>.<chain>.age
set -u
apk add --no-cache -q age >/dev/null || { echo "cannot install age"; exit 1; }

remote=":s3:$S3_BUCKET/$S3_PREFIX"
sent=/spool/.sent
stage=/tmp/stage
mkdir -p "$sent" "$stage"
echo "encrypting and copying /spool to the bucket under $S3_PREFIX/ every ${UPLOAD_EVERY}s" \
  "with $(rclone version | head -n 1), age $(age --version)"

# send <file> <recipient file, or - to send as is> <object>
send() {
  if [ "$2" = - ]; then
    cp "$1" "$stage/object" || return 1
  else
    # age 1.4 warns on every X25519 encryption (the agent's Debian age 1.2 makes no
    # post-quantum keys): show age's output only when it fails.
    age -R "$2" -o "$stage/object" "$1" 2> "$stage/age.log" || { cat "$stage/age.log"; return 1; }
  fi
  rclone copyto "$stage/object" "$remote/$3" --log-level ERROR $S3_EXTRA_FLAGS || return 1
  rm -f "$stage/object"
}

round() {
  for dir in /spool/[0-9]*; do
    v=$(basename "$dir")
    current=""
    for chain_dir in "$dir"/chains/*; do
      [ -f "$chain_dir/recipient" ] || continue
      chain=$(basename "$chain_dir")
      current=$chain
      mark="$sent/$v/chains/$chain"
      mkdir -p "$mark/base"
      if [ ! -e "$mark/key" ]; then
        send "$chain_dir/key.age" - "$v/chains/$chain/key.age" && touch "$mark/key"
      fi
      for file in "$chain_dir"/base/*.tar.gz; do
        [ -e "$file" ] || continue
        name=$(basename "$file")
        [ -e "$mark/base/$name" ] && continue
        send "$file" "$chain_dir/recipient" "$v/chains/$chain/base/$name.age" && touch "$mark/base/$name" \
          && echo "sent $v/chains/$chain/base/$name.age"
      done
    done
    [ -n "$current" ] || continue
    mkdir -p "$sent/$v/wal"
    for file in "$dir"/wal/*; do
      [ -e "$file" ] || continue
      name=$(basename "$file")
      case "$name" in
        *.partial)
          size=$(stat -c %s "$file")
          [ "$(cat "$sent/$v/wal/$name" 2>/dev/null)" = "$size" ] && continue
          send "$file" "$dir/chains/$current/recipient" "$v/wal/$name.$current.age" \
            && echo "$size" > "$sent/$v/wal/$name"
          ;;
        *)
          [ -e "$sent/$v/wal/$name" ] && continue
          send "$file" "$dir/chains/$current/recipient" "$v/wal/$name.$current.age" && touch "$sent/$v/wal/$name"
          ;;
      esac
    done
  done
}

report() {
  for dir in /spool/[0-9]*; do
    v=$(basename "$dir")
    chains=$(rclone lsf "$remote/$v/chains" --dirs-only $S3_EXTRA_FLAGS 2>/dev/null | wc -l)
    backups=$(rclone lsf -R "$remote/$v/chains" --files-only --include "*.tar.gz.age" $S3_EXTRA_FLAGS 2>/dev/null | wc -l)
    wal=$(rclone lsf "$remote/$v/wal" $S3_EXTRA_FLAGS 2>/dev/null | wc -l)
    plain=$(rclone lsf -R "$remote/$v" --files-only --exclude "*.age" $S3_EXTRA_FLAGS 2>/dev/null | wc -l)
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) bucket, source $v: $chains chains, $backups base backups," \
      "$wal WAL files, $plain files not encrypted"
  done
}

rounds=0
while true; do
  round
  [ $((rounds % 10)) -eq 0 ] && report
  rounds=$((rounds + 1))
  sleep "$UPLOAD_EVERY"
done
