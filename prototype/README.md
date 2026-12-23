# Walback prototype

Throwaway code that answers the questions of section 4.3 of `docs/specification.md` on a test Dokploy, before the
architecture is fixed. The real code will replace it.

- The test Dokploy is driven only through its API: everything that runs on the server is deployed by Dokploy.
- Addresses and keys live in the `.env` file at the repository root (see `.env.example`), never in the repository.
- Scripts never print a secret: for passwords and keys they only say whether the API returned one.

```bash
pnpm install
pnpm generate     # Dokploy API types; set DOKPLOY_REF=<tag> to match the instance
pnpm step1        # read-only survey of what the API key can see and read
pnpm step2        # creates the project, a source database per version (15 to 19), activates them, deploys the tools
pnpm step3        # deploys the throwaway agent: WAL stream, base backups, encryption, copy to S3
pnpm step4 18     # restores source-18 to three minutes ago (or to the UTC time given after the version)
FULL_EVERY=300 pnpm step3   # starts a new chain every 5 minutes instead of every hour, to test a chain change
INCREMENTAL_EVERY=180 pnpm step3   # an incremental backup every 3 minutes instead of 15
pnpm check [n]    # databases' replication log lines and the last n lines of every compose container
pnpm member invite | grant         # invites a dedicated Dokploy member, then gives it its rights
pnpm member s3                     # copies the S3 destination's settings into .env, for the member's runs
WALBACK_AS=member pnpm member probe   # what that member sees, reads and is refused
WALBACK_AS=member pnpm step4 18    # any step, run with the member's key
```

Step 2 creates, in a project named `walback-prototype` (safe to delete as a whole):

- `source-15` to `source-19`, with a `pg_hba.conf` mounted as a file and the activation arguments
  (`hba_file`, `max_slot_wal_keep_size`, `summarize_wal` from 17);
- `walback-prototype-tools`, a compose service: `setup` creates the `walback` replication role and a `ticks` table on
  each database, then opens a replication connection; `writer` adds one row per second to each `ticks` table.

The replication role's password is generated on first run and kept in `.env` as `WALBACK_REPLICATION_PASSWORD`.

Step 3 deploys `walback-prototype-agent`, a compose service on PostgreSQL 19 client tools:

- `receive-15` to `receive-19` stream each database's WAL through a replication slot named `walback`
  (`pg_receivewal --compress=gzip`);
- `backup` takes the base backups in chains: every hour a new chain, with its own age key pair, starts with a full
  backup, followed every 15 minutes by an incremental one from 17 on. The chain's private key is sealed with the
  master public key (`key.age`) and forgotten: the agent never holds a private key;
- `upload` encrypts everything with age (backups with their chain's public key, WAL with the current chain's) and
  copies it with rclone to the S3 destination declared in Dokploy, under `walback-prototype-sealed/`. Without a
  destination the service is left out and everything stays on the agent's volume; run `pnpm step3` again once the
  destination exists. With several destinations, name one in `WALBACK_S3_DESTINATION` in `.env`.

The master key pair is generated on first run and its private half kept in `.env` as `WALBACK_MASTER_IDENTITY`:
without it, nothing in the bucket can be restored. Steps 3 and 4 used `walback-prototype/`, unencrypted, before
encryption came in (step 5).

Step 4 restores a source database to a minute without any image of its own:

1. The script, in the interface's place, picks the chain in the bucket, and opens with the master key the private
   keys of that chain and of the next one (WAL uploaded after a chain change is encrypted with the new chain's key).
   `restored-<version>-<minute>` is created with the source's image, user and password, and is not deployed.
2. `walback-prototype-restore-<version>`, a one-shot compose service, fills the restored database's volume:
   `fetch` downloads the backup chain and the WAL from S3 and decrypts them with the chain keys it gets as variables
   (never the master key), `prepare` (on the source's image) combines the chain, puts the WAL in `pg_wal` and sets
   `recovery_target_time`.
3. The restored database is deployed: its own image replays the WAL up to the minute and opens the database.
4. `verify` compares its rows with the source's, then the one-shot service, and its variables with it, is deleted
   and the volume kept.

`pnpm member` checks what a Dokploy member dedicated to Walback can do in the free part of Dokploy. `invite` prints
an invitation link; accepting it sets the member's password, which only a person types, and the member then creates
its API key, kept in `.env` as `DOKPLOY_MEMBER_API_KEY`. `grant` gives it the `walback-prototype` project without
`walback-prototype-decoy`, a compose service standing for the user's applications, and without the `walback-other`
project. `probe` shows, with the member's key, what it sees, reads and is refused, and tries to change and delete
both decoys. A member cannot read Dokploy's S3 destinations: `s3` copies the destination's settings into `.env`
(`WALBACK_S3_*`), as the user would type them in Walback, and every step then uses those settings.

TypeScript stays on 5.x: openapi-typescript needs the TypeScript JavaScript API, which TypeScript 7 no longer ships.
