# 0032. Back up the tool data to the repository, encrypted to the master key and signed by a certified interface key

- Status: accepted
- Date: 2026-12-20
- Amended: 2026-12-20, what starts the 24 hours before the server deletes (see "Amendment" below)
- Amended: 2026-12-21, a journal of each tool backup for the overview (see "Amendment" below)

## Context

Step S21 of the v1 plan. The interface keeps its own data in one SQLite file (ADR 0003): accounts and their passkeys,
the account keys and their sealed copies, the sealed secrets (master key, platform key, agents' signing keys, ADR 0011
and 0027), the settings with the storage secret key and the alert address in clear (ADR 0012), what the monitoring
keeps, the registry of agents and protected databases, the procedures (ADR 0027), and the audit log. The specification
asks that the tool back itself up on its storage, and that a new installation stand up again elsewhere with the master
key alone (sections 4.4, 6 and 7). ADR 0008 left the folder `interface/` of the repository to this step, outside its
format.

The forces:

- **Who can read it.** The file holds the storage secret key and the webhook address in clear. A copy that leaves the
  server must hold neither in clear.
- **Who wrote it.** The master public key is public: encrypting to it says nothing of the writer. Whoever can write in
  the bucket could drop a forged copy that a restore would take: an account public key of theirs marked confirmed, so
  that the next administrator who shares the secrets shares them with the attacker (ADR 0011, consequences). The copy
  must be signed by a key that a new installation trusts from the master key alone.
- **Unattended.** The server makes the copies at night, without an administrator: the master private key and the
  certification key, opened only in a browser (ADR 0007), are not there.
- **Consistent.** The monitoring writes every minute, procedures at any time: the copy must be one moment of the file.
- **Restorable by an older or newer Pitrus.** The schema of the tool data changes with Pitrus (drizzle-kit migrations,
  each with a name). A version of Pitrus can migrate a copy made by an older one, not one made by a newer one.

## Decision

### What is copied, and how

- The whole tool data, every table, taken in one read transaction by `VACUUM INTO` a file of a private folder (mode 0700) next to the tool data, readable by its owner only, deleted once the copy is stored or has failed. Encrypted as
  it streams from that file: nothing else of the tool data is written to disk.
- The content is the SQLite 3 file itself, the format of the tool data (ADR 0003): neutral, documented, readable by any
  SQLite. A tool backup names no platform and no engine beyond what the tool data holds.

### Where, and in what form

Under the folder `interface/` of the repository, which no agent can take as its identifier (ADR 0008):

```text
interface/<interface>/certificate              the interface certificate: its signing key, signed by the certification key
interface/<interface>/retired                  its retirement, if a restore retired it, signed by the certification key
interface/<interface>/<backup>/key             the backup's private key, sealed to the master public key (age)
interface/<interface>/<backup>/data            the tool data, encrypted to the backup's public key (age)
interface/<interface>/<backup>/manifest        the manifest, signed by the interface's key, written last
```

- `<interface>` is the identifier of an interface signing key: lower-case letters, digits and single hyphens, made at
  random when the key is made. A new key takes a new identifier, as a new agent key does (ADR 0009): the copies signed
  by an earlier key stay verifiable by its own certificate.
- `<backup>` is the time the copy was started, in UTC to the millisecond, `YYYYMMDD-HHMMSS-mmm`: the keys sort in time
  order.
- **Two levels of keys, as a chain** (specification, section 6): each copy has its own hybrid key pair, made by the
  server; the data is encrypted to its public key, and its private key is sealed to the master public key, then
  forgotten. With the master key alone, `age --decrypt` opens `key`, then `data`. The restore hands only the private key
  of the copy restored to the server, never the master key.
- **Signed documents** of the repository's form (ADR 0009: the exact bytes, then one line of signature, format 1), of
  three new types:
  - `interface-certificate`: `interface`, `signingKey`, `issued`, signed by the certification key;
  - `interface-retirement`: `interface`, `retired` (the time of the last copy of that key still trusted), `issued`,
    signed by the certification key;
  - `tool-backup`: `interface`, `backup`, `created`, `schema` (the name of the latest migration of the tool data the
    copy holds, an opaque text), `key` and `data` (each its `size` and `digest`, SHA-256 of the bytes stored), signed by
    the interface's key.
    A reader checks the certificate, then the signature of the manifest, then the fields, then that the document names
    the folder that holds it; it reads `key` and `data` only through the manifest, the size before any byte, the digest
    as it streams (ADR 0008). An object under `interface/` that no verified manifest lists is never used. The manifest
    is written after `key` and `data`: a copy cut short has no manifest, and does not exist.

### Who signs, and with which key

- **The interface signing key**, an Ed25519 key as an agent's, is made by the server and kept in clear in the tool data,
  like the storage secret key and for the same reason (ADR 0012): the server signs at night, alone. The API never gives
  it back, nothing logs it.
- **Certified in the browser**, by the certification key derived from the master key (ADR 0009), over the verifying key
  the server shows: at the first visit, as soon as the master key is made; afterwards, from the overview, by any
  administrator who opens the master key (unlocked, or its file provided). The server takes a certificate only if the
  certification key of the installation signed it for its current key and identifier; such a certificate proves the
  master key, which a stolen session cannot forge, so it needs no confirmation by a passkey.
- No copy is made until the key is certified: the overview says so, and offers the certification, as soon as the
  master key exists. Once the storage and the master key are set, a key left without its certificate counts as copies
  that fail, with the reason `uncertified`: the same alert after the same delay. The first visit says so when its
  certification fails, instead of going on in silence.
- **A restore makes a new key**, with a new identifier, which the browser certifies in the same gesture: the key of the
  server that was lost may have leaked with it. The copies of the old key stay readable through their certificate.
- **A restore retires the old key**, in the same gesture: the browser signs with the certification key the retirement
  of the interface that made the copy restored, at the time of that copy, and the server stores it under
  `interface/<interface>/retired` before it changes anything. A reader then refuses every manifest of that interface
  created after that time: whoever took the lost server, and its key with it, can still write copies in the bucket, but
  none of them is offered to a later restore. A retirement already stored keeps its earlier time. The restore screen
  shows the interface that made each copy, not only its date, so that the person sees which server a copy comes from.
- **A server that finds itself retired makes itself a new key.** A restore retires the interface of the copy whether its
  server is lost or not: a rehearsal against the real bucket, or a move without stopping the old server, retires a
  server in service, all of whose copies would be refused from then on. Before each copy, the server reads the
  retirement of its own interface; if one verifies, it makes a new interface key with a new identifier, without a
  certificate, and records `tool_backup_rekeyed`. Its copies then fail as `uncertified`, alert after the same delay, and
  the overview offers to certify the new key: a holder of the master key brings it back, and a server without it never
  is. A retirement that does not verify is not one: the copy's own check then refuses it, so the copies fail and alert.
  A reader counts a retirement that does not verify among the objects refused, and does not treat the interface as
  retired: refusing every copy of an interface on an object that anyone with the storage key can write would let them
  stop every restore. A retirement unreadable is worth one deleted, and protects nothing; both take the storage key,
  which the procedure has changed after a compromise. The written procedure says never to restore against the bucket of
  a server still running: rehearse on a copy of the prefix, and stop the old server before a move.
- **The retirement holds only once the storage key changes.** The key of the lost server can also delete objects of
  the bucket, the retirement among them, and the thief's copies would be trusted again. The written procedure has the
  person replace the storage access key after a compromise, before the restore.
- What the signature proves: the copy was made by an interface that a holder of the master key certified. Whoever holds
  the server holds its key and can sign a copy: that is having the server, outside this threat (ADR 0011).

### When

The server looks every minute whether a copy is due:

- when none was made yet, once the storage, the master key and the certificate are set;
- 24 hours after the start of the last copy that succeeded;
- after a change that a restore must bring back: any action of the audit log since the start of the last copy, but
  signing in with a passkey and signing out, a failed sign-in, a refused setup, an unlock, and handing over or
  forgetting the platform key, which change nothing kept. A sign-in with a recovery code counts: it spends the code,
  which a restore must not bring back. Since the server looks every minute, changes made together go in one copy;
- **before an upgrade**: when the server starts on a tool data that a migration will change, it first keeps the file
  as it is, in the private folder, and stores it as a tool backup of the earlier schema as soon as it can, before any
  other copy; a version that has to be rolled back finds it. Until it is stored, it stays there, and the server tries
  again at each look;
- on demand, from the overview.

A copy that fails is tried again five minutes later.

### How many are kept

- With the retention `pitrus_deletes` (ADR 0012), the server keeps every copy of the last 24 hours, and the newest copy
  of each of the 30 days before (UTC days); it deletes the others once a day, after the first copy that succeeds 24
  hours after its last deletion, never after each copy a change brings. It deletes nothing in the 24 hours after the
  mode became `pitrus_deletes`, as ADR 0012 asks ("A change of mode deletes nothing"): a mode chosen by mistake, or by
  someone who should not have, is seen and undone before any copy goes. It never deletes the
  newest copy, nor an object it could not verify (a forged or damaged copy stays for the person to see), and deletes a
  copy's manifest first, so that a deletion cut short leaves no copy that looks whole. A copy cut short (no manifest)
  of its own key older than a day is deleted too. Copies under other interface identifiers count by their dates the
  same way.
- With `lifecycle_rules` and `keep_everything`, Pitrus deletes nothing: its key may only write, and a rule of the
  bucket on the prefix `interface/` is the person's choice (step S19 guides the rules).

### The alert

- A failure counts from the first attempt that failed after a success. Once it has lasted 15 minutes (three attempts),
  the server alerts `tool-backup-failing`, a new kind of the interface (ADR 0023), through the alert channel, then at
  most every six hours while it lasts. The alert names no agent and no database; in a chat message it reads "On the
  interface". The server sends it itself, apart from the monitoring's rounds, since a storage it cannot reach is one of
  the causes, and the monitoring alerts on nothing then.
- The overview shows when the last copy was made, whether copies fail and since when, why in a neutral word (storage
  unreachable, refused, or other), when the next one is due, and a button that makes one now; or that the copies wait
  for the storage, the master key or the certificate.

### The restore

On an installation with no account yet, the first visit offers to restore instead of setting up, with the setup token:

1. The person enters the storage and provides the master key file. The browser derives the certification key, and
   sends the server its public key with the storage settings. The server lists `interface/`, verifies each certificate
   with it, each manifest with the certified key, reads the sealed key of each copy against its manifest, and answers
   the copies found, newest first, with their sealed keys, and the verifying key and identifier of the new interface key
   it made for this installation.
2. The browser opens the sealed key of the copy chosen with the master key, certifies the new interface key, signs the
   retirement of the copy's interface at the copy's time, and sends the three. The server reads the manifest again,
   checks the certificate against its new key and that the retirement names that interface and that time, downloads
   `data` verified, decrypts it into the private folder, and opens it there:
   - it refuses a copy that holds a migration it does not know (a newer Pitrus made it), naming it, before changing
     anything; it brings an older one to its own schema;
   - it refuses a copy whose certification key is not the one the browser derived;
   - it stores the retirement in the bucket;
   - then, in one transaction of the live tool data, it replaces every table with the copy's, closes every session,
     drops the ceremonies under way, and puts its new interface key and certificate in place of the old ones. Nothing
     is changed if any of it fails.
3. The audit log records `tool_restored`, with the time of the copy, and a copy under the new key is due at once.

What does not come back as it was, and the written procedure says so (`docs/restore-the-tool.md`):

- **Sessions**: all closed; everyone signs in again.
- **Passkeys** are bound to the address of the interface (its relying party, ADR 0004). On the same address, they work
  as before, and so do the copies of the account keys sealed by their PRF output. On another address, none of them
  answers: each administrator signs in with a recovery code, adds a passkey in the 15 minutes that follow, and opens
  their account key with their passphrase; one who has no passphrase replaces their account key and gets the secrets
  back from another administrator, or provides the master key again (ADR 0011). The procedure advises keeping the same
  address.
- **Sealed copies and sealed secrets** (the account keys, the master key, the platform key, the agents' signing keys):
  bound to the installation identifier, which the copy brings back (ADR 0011), so they open as before. What changed
  after the copy is lost with the rest: a passphrase changed since opens nothing, the one before does.
- **What happened after the copy**: a passphrase changed since, an invitation, a recovery code used since. An agent
  installed after the copy runs and writes its chains, but the registry does not know it and no administrator holds
  its signing key: the person removes its service on the platform and protects its databases again, which installs a
  new agent on that server. A copy is made a minute after each change to keep this window short.
- **Procedures** left running, cleaning up or waiting for the person in the copy are interrupted once the restore is
  committed, as at a start of the server (`interruptLeftOver`, ADR 0027): the screen offers to resume or clean up.
- **The secrets in clear after a compromise.** The storage access key and the alert address come back as they were.
  The written procedure has them replaced, at the provider before the restore, then in the settings.
- **The databases on the lost server.** When the interface shared its server with the databases, their agents went
  with it: the overview shows them silent, and alerts, while the restore windows stay readable from the bucket.
  Getting those databases back elsewhere is not a restore of the tool.
- The platform key handed over and the confirmations live in memory: a new installation has none.

## Consequences

- A leak of a tool backup gives nothing without the master key; a forged copy is refused before anything is decrypted.
- The tool data now holds one more secret in clear, the interface signing key: whoever reads the tool data can sign a
  copy, which ADR 0011 already counts as having the server.
- An installation whose interface key is not certified is not backed up: the first visit certifies it, so this is the
  case of an installation made before this step, which the overview leads to the certification.
- A restore needs the same version of Pitrus or a later one (specification, section 7); the copy kept before each
  upgrade covers a rollback.
- The restore keeps the tool data of the copy: the storage settings come from it, not from what was typed to find it.
  If the new server reaches the storage at another address, the settings are changed once signed in.
- The repository format gains three document types and the folder `interface/`; a reader of format 1 that does not know
  them never reads that folder (ADR 0008).
- The kinds of alert gain `tool-backup-failing`: adding a kind is compatible (ADR 0023).
- The specification changes: sections 3.6, 4.4, 6 and 7.

## Alternatives considered

- **Encrypt the data to the master public key directly.** One object less, but the restore would decrypt in the
  browser, which would then send the whole tool data in clear to the server; with a key per copy, the server decrypts
  and checks the stream itself, and receives only the key of that copy.
- **Sign with a key derived from the master key**, as the certification key: the server would need the master key at
  night.
- **Sign with an HMAC key kept in the tool data**: nobody but the server could verify it, and a new installation does
  not have it.
- **A JSON export of each table** instead of the SQLite file: readable across versions without SQLite, but a second
  format of the whole tool data to write, read and keep in step with every migration; the migrations already bring an
  older file up to date.
- **Keep the old interface key after a restore**: simpler, but the key of a lost server may be in the wrong hands.
- **Copy only on a schedule**: a day of changes lost at worst, among them an agent's sealed signing key, which no
  backup elsewhere holds.
- **Replace the tool data file and restart the process**: Pitrus would depend on the platform restarting it, and the
  tests and a local run would not. Copying the tables in one transaction needs no restart.

## Amendment of 2026-12-20: what starts the 24 hours before the server deletes

[ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md) makes one function of the settings,
`deletingSince`, give both retentions, of the tool backups and of the databases' backups, the moment from which the
24 hours run. They start again when the storage is saved with another mode, another kept duration or another place
(address, bucket, prefix), and when the tool data is restored, which brings back settings older than the server's: no
longer at a change of mode only.

## Amendment of 2026-12-21: the written procedure is a guide

The written procedure this record names, `docs/restore-the-tool.md`, moved with the other guides to
[`docs/guides/recover-the-tool.md`](../guides/recover-the-tool.md). Its content and the decision are unchanged.

## Amendment of 2026-12-21: a journal of each tool backup

Step S31 of the v1 plan redraws the overview, whose tool backups show a bar of the last 14 days, each day with its
attempts: when, why (the first, the daily one, after a change, again after a failure, before an upgrade, on demand),
whether it was stored or failed and in which neutral word, and the size of what was stored. The repository holds only
the copies that succeeded, and the server forgot its failures once one succeeded. So the server now keeps a journal of
its attempts in the tool data, beside the status of the copies:

- an entry for each copy stored, with its size, kept as long as that copy exists: it goes when the retention of Pitrus
  deletes the copy, or, with the rules of the bucket deleting (`lifecycle_rules`), when the server, once a day, finds
  it gone from the bucket; an hour of grace after the copy keeps a listing that lags from taking it;
- an entry for each failed attempt, kept as long as a copy older than it is kept: it goes once no older copy is left;
- with `keep_everything`, nothing goes.

The journal is read by `GET /api/tool-backup/journal`, for the last 14 days by default (one to 366), and the status
gives the size of the last copy. It never holds a secret, a key or an object's name: a time, a reason, an outcome, a
neutral word for a failure and a size. A replaced master key and a restore of the tool data empty it, since the copies
it tells of are no longer those the installation can open. The journal is not in the copies themselves: a restored
installation starts a new one.

## Amendment of 2026-12-26: what a restore brings back of the ways in

With [ADR 0057](0057-let-each-person-choose-how-they-sign-in.md), a restore also brings back the passwords and the TOTP
secrets, which do not depend on the address of the interface: on another address, an account with a password signs in as
before, and only the passkeys are made again. The agents' signing keys sealed to the master key come back too. A sign-in
with a password makes no copy, like a sign-in with a passkey.
