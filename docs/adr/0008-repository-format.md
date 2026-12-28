# 0008. Lay out the repository with append-only signed indexes

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-19, the state says when the agent released an abandoned database (see "Amendment" below)
- Amended: 2026-12-28, the current segment uploaded in pieces (see "Amendment of 2026-12-28" below)

## Context

The repository is everything an installation stores in object storage: the backups and the log of each protected
database, encrypted by the agent, and what proves who wrote them (specification, section 4.4). It must be enough on
its own: an installation that holds only the master key finds and verifies everything there (repository takeover).
Its format is one of the things section 4.8 makes neutral from the first version, because changing it later means
migrating every user's backups: it names no platform and no engine, and the positions in the log and the lineages are
opaque texts that only the engine reads.

What the format must carry, from sections 4.4, 6 and 7 of the specification and the interfaces of the seams
(ADR 0006):

- for each object, its digest, its size, the chain key that encrypts it and its place in the chain: full or
  incremental backup, segment, current segment;
- for each chain, its engine and the engine's version, its lineage, its public key and its private key sealed to the
  master key; for each backup, its bounds and its basis (the manifest an incremental backup of PostgreSQL builds on);
  for each segment, when the agent received it and, when the engine sets them, what it proves of the times of its
  changes;
- the log is encrypted with the key of the latest chain at the time of upload, not with the key of the chain it
  extends: restoring from a chain can need the key of the next one, or further when uploads lagged;
- the current segment is uploaded again each time it grows, and exists under two keys when the chain changes while it
  is being written;
- the agent's state: when it last uploaded, how far behind it is, the log the database retains for it.

Two questions were left by the review of the stream encryption (ADR 0002): whether the size of an object is checked
against the index before it is decrypted, and whether its digest is checked before the decryption or during it.

### The size of an index

An index entry of a segment, in JSON, takes about 380 bytes (measured on an entry with a 24-character segment name,
positions of PostgreSQL's form, two time ranges and a SHA-256 digest). A chain lasts from one full backup to the next:
a week with a weekly full backup.

| Database                                    | Segments per week | Index at the end of the week |
| ------------------------------------------- | ----------------- | ---------------------------- |
| quiet: a 16 MB segment a minute             | 10 080            | 3.9 MB                       |
| busy: 10 MB/s of log, a segment every 1.6 s | 378 000           | 145 MB                       |

An index rewritten whole at each upload would rewrite 145 MB every 1.6 seconds at the end of a busy week, and sign
it each time. Even the quiet database would rewrite 4 MB a minute, plus each upload of the current segment.

### SHA-256 in plain JavaScript

The core runs in browsers too (ADR 0007), and Web Crypto has no incremental hash: `crypto.subtle.digest` takes the
whole input. @noble/hashes hashes a stream incrementally; measured on the machine of ADR 0002 (Apple M1 Pro, Node.js
26.15.1), on 512 MiB in chunks of 64 KiB: 303 MB/s, against 2 326 MB/s for `node:crypto`.

## Decision

### Layout

Keys are relative to the repository; the adapter of the object storage puts them under the installation's prefix.

```text
<agent>/agent                                       certificate of the agent's signing key (ADR 0009)
<agent>/state                                       state of the agent, signed
<agent>/<database>/chains/<chain>/key               the chain's private key, sealed to the master key
<agent>/<database>/chains/<chain>/index/<part>      the parts of the chain's index, signed, from 0000000000
<agent>/<database>/chains/<chain>/backup-<n>        backup n: 0 is the full backup, the next ones incremental
<agent>/<database>/chains/<chain>/backup-<n>.basis  its basis
<agent>/<database>/log/<lineage>/<segment>.<chain>              a complete segment, encrypted with <chain>'s key
<agent>/<database>/log/<lineage>/<segment>.<chain>.current-<u>  upload u of the current segment
interface/                                          the tool backups, outside this format (step S21)
```

- `<agent>`, `<database>` and `<chain>` are Pitrus's identifiers: lower-case letters, digits and single hyphens, at
  most 63 characters, as resource names (ADR 0005). An agent cannot be named `interface`, a database `agent` or
  `state`. The database identifier is the one Pitrus gives at activation; the agent's is given at its installation;
  the chain's by the agent when it starts the chain.
- `<lineage>` and `<segment>` are opaque texts of the engine, escaped: letters, digits, `_` and `-` stay, every other
  byte of their UTF-8 becomes `%XX`. No `/` nor `.` remains, so a text stays one level of the key, never runs into the
  suffixes after it, and two texts never give the same key. A text that is not well-formed Unicode (a lone surrogate,
  which UTF-8 would write as U+FFFD) is refused, since it would share its key with another. A PostgreSQL position
  such as `0/16B3748` is never in a key; a timeline and a segment file name keep their digits.
- The log's folder is `log/`, not `wal/` as in the specification before the vocabulary decision of 2026-12-18: the
  format names no engine.
- An object is written once. A key that a verified index lists never receives other bytes: an agent may retry an
  upload that failed before it listed the object, never after. A segment that two indexes list is one object,
  uploaded once, with the same digest in both. Each upload of the current segment is a new object, numbered by the
  agent, so that the object an index lists never changes under it.

### Documents

The index parts, the state and the certificates are JSON documents signed by the exact bytes stored (ADR 0009). Each
carries `"format": 1` and its `type`. Reading one checks the signature first, then the format: a document of another
format version is refused as `unsupported-format`, and within a version a field the format does not define is
refused, so that two versions of Pitrus never read one document two ways. Instants are ISO 8601 in UTC to the
millisecond (`2026-12-19T10:00:00.000Z`), and nothing else is read. Sizes are integers of bytes. Positions, lineages
and segment names are the engine's texts, as they are.

### The index of a chain

The index is a sequence of parts, numbered from 0. Each part lists what was uploaded since the previous one, is
signed by the agent, and names the digest of the previous part (`previous`), so that the parts are read in one order
only and none can be removed from the middle. The agent never rewrites a part. The index of a chain is what its parts
give once read in order.

- Every part: `agent`, `database`, `chain` (checked against the folder that holds it), `part` (its number, checked
  against its key), `previous` (absent in part 0 only), `written`, `entries`, `closed`.
- Part 0 alone has a `header`: `engine` (`name`, `version`), `lineage`, `chainKey` (the chain's public key), `sealedKey`
  (`size` and `digest` of the object `key`), and optionally `previousChain`, `databaseName` and `platform` (`name` and
  `id`: the platform that runs the database and its identifier there, opaque, so that a database can change
  platform).
- An entry has `place`, `size`, `digest`, `encryptedWith` (the identifier of the chain whose key encrypts the
  object), and by place:
  - `backup`: `number`, `kind` (`full` or `incremental`), `form` (`physical` or `logical`), `start`, `end` (positions)
    and `times`;
  - `basis`: the `number` of its backup;
  - `segment`: `name`, `start`, `end`, `received`, and `changes` when the engine sets them: an `end`, and a `start`
    left out when the engine does not prove it (ADR 0010). Changed on 2026-12-19, before any real data was written,
    from a `start` always present: the format version stays 1;
  - `current-segment`: the same, and `upload`, the number of the upload.
- The key of each object follows from its entry; the index does not store keys, so it cannot point anywhere else.
- The rules, which the agent's writer applies before signing and every reader applies again:
  - backups are numbered from 0, one after the other; backup 0 alone is full; backups and bases are encrypted with
    their own chain's key; a basis follows its backup, once;
  - a complete segment is listed once; an upload of the current segment replaces the previous upload of the same
    segment and must have a higher number; a complete segment replaces its uploads; no upload follows it;
  - the change times of a segment, when they have a `start`, do not end before it;
  - a part with `closed: true` is the last: the agent closes an index when the chain no longer gains objects.
- Which index lists a segment is the agent's rule (step S09), which the format allows: the index of a chain lists
  every object that a restore from that chain needs, the log included, from the start of its full backup to the
  segment that holds the end of the next chain's full backup, whichever chain's key encrypts it. `encryptedWith` may
  name a later chain of the same database, never an earlier one: the writer and every reader refuse the
  `previousChain` of the header; the verification requires the chain named to have a verified index, which records
  its sealed key, and to follow the index's chain through the `previousChain` of each header, which catches a chain
  two or more steps back.
- At a change of chain, the current segment exists under two keys: its earlier uploads with the old chain's key, the
  later ones with the new chain's. The index lists only the last upload; the earlier ones are listed by no index,
  never used, and the agent deletes them once the segment is complete (section 7).
- Reading stops at the first part refused (bad signature, wrong folder, broken link, a part after a closed one, a
  broken rule): the parts before it stay, since the agent signed each of them, and none after it is trusted. The
  entries of the part refused that were applied before the broken one are undone.
- A reader that holds an index it verified continues it with the parts that follow (`continueChainIndex`): the first
  must be numbered `parts` and name `head`, and the result is the one a reading from part 0 gives. The verification
  takes such indexes (`indexes`): it reads the stored part at each head again, and continues from it if its digest is
  still `head` and its signature verifies; otherwise it reads the index from part 0. Reading and writing a part cost
  what the part holds, not the size of the index: the state of the index is changed in place, and the index of a
  written part is not built at all: `ChainIndexWriter.index` gives the index of the parts written, built when first
  asked for after a part.

### The cadence of parts

Reading a part costs about 1.2 ms, of which 1.05 ms is the Ed25519 verification of @noble/curves; writing one about
0.5 ms (measured on the machine of ADR 0002, Apple M1 Pro, Node.js 26.15.1). The number of parts, not their size,
sets the time of a reading from part 0, which a takeover and a first verification in a browser do.

**The agent writes at most one part per index every 60 seconds**, the part that closes an index excepted. A part
lists what was uploaded since the previous one: when uploads are a minute or more apart (a quiet database, the
current segment sent each minute), each is listed as soon as it is uploaded; when they are closer, the part waits
for the end of the 60 seconds and lists them together. The parts of one index are written one at a time, through one
queue: a part is written, then stored, before the next is written, so that no part is stored before the one it
names. Readers do not check this rule: the times it would rest on are
the agent's, and a clock that goes back must not stop an agent.

| Over a weekly chain                            | Parts   | Reading from part 0                         |
| ---------------------------------------------- | ------- | ------------------------------------------- |
| this rule                                      | 10 081  | about 12 s (measured: 8 640 parts in 9.9 s) |
| a part every 10 s                              | 60 481  | 74 s (measured)                             |
| a part per upload, busy database (every 1.6 s) | 378 001 | about 7.5 minutes                           |
| continuing a verified index with one new part  | 1       | 0.02 s (measured, after 60 479 parts)       |

A verification from scratch reads every kept chain: ten databases keeping a month of weekly chains, fifty chains,
take about ten minutes of one core; the interface then continues from the indexes it keeps, and reads only the new
parts.

What it costs: an object is not safe until a part lists it, since a reader that finds it in no index never uses it.
When uploads come faster than once a minute, the last restorable minute recedes by up to 60 seconds more than the
upload itself takes.

### Objects

- **Digest**: SHA-256 of the bytes stored, which are encrypted, written `sha256:` and 64 hexadecimal digits. It can
  be checked before any key is opened, by the server that holds only public keys (ADR 0007), and by `sha256sum`. The
  core computes it with @noble/hashes, which runs everywhere the core does; a program in Node.js may pass the
  SHA-256 of `node:crypto`, about eight times faster, through the `sha256` option.
- **Sealed chain key**: an age file, encrypted to the master public key, whose content is the text of the chain's
  private key: `age --decrypt` opens it with the master key alone, then the backups with it.
- **Basis**: a separate object next to its backup, encrypted with the chain's key like the rest.

### Checking an object as it is read

- An object is opened only if a verified index lists it (`openListedObject`); anything else is `unlisted-object`.
- Its **size is checked before any byte is read or decrypted**: the size the storage reports must be the one the index
  records, or the object is refused as `size-mismatch` before decryption starts.
- Its **digest is checked during the stream**, not before. The bytes pass through as they arrive, counted and hashed;
  at the end, if the size or the digest differs, the stream fails with `size-mismatch` or `digest-mismatch` instead
  of ending. A stream longer than recorded fails as soon as it runs past its size. When the object is decrypted, the
  decrypted stream ends only once the digest has matched: this rests on a decryption that fails when its input
  fails, which age does (tried on objects of 0, 1, 1 000, 65 536, 65 537 and 131 072 bytes, on both sides of its
  64 KiB chunks), and which a test of the repository checks with a forgery that age decrypts without complaint. A
  `StreamEncryption` that ended its output on an input error would break the guarantee.
- So whoever reads a stream, decrypted or not, holds untrusted bytes until it ends without an error. The restore job
  writes them to a temporary file of its work volume and moves it into place only after the end, deleting it on an
  error; the interface reads small objects (a sealed key) whole before using them. Nothing parses, decompresses into
  the database's volume or executes what it read before the end.

### The agent's state

`<agent>/state`, signed by the agent: `sequence` (higher at each state written), `written`, and for each database
`database`, `chains` (each chain the agent keeps with the number of `parts` of its index), and optionally
`lastUpload`, `uploadLagSeconds` and `retainedLogBytes`. A reader compares the parts of each index with the state to
notice an index rolled back or deleted (ADR 0009).

What the agent must keep to (step S09), or the verification reports a rollback that did not happen, or misses one:

- The `sequence` survives a restart of the agent: it is stored with the agent's data, or read back from the state in
  the repository and continued. A state written with a lower sequence after a restart is reported as `rolled-back`.
- The state is written after the parts it counts are stored: a state that counts a part not yet stored is reported as
  an index rolled back.
- A closed chain stays in the state until its objects are deleted: the state is what notices its index deleted.

The progress a verification gives (`progress`: the sequence of each state, the parts of each index) only grows: the
interface keeps it between verifications, and prunes it of the chains it deleted and the agents it removed, which
would otherwise be reported as missing.

### The object storage port

`ObjectStorage` in the core (`put`, `get` with the size before the content, `stat`, `list` by prefix in the order of
the keys' bytes, `delete`), with web streams; an S3 adapter implements it in the programs. `MemoryObjectStorage` and
`objectStorageContract`, in `@pitrus/core/testing`, are its fake and the contract every adapter replays.

## Consequences

- An upload costs one new part, whose size is that of what it adds, not of the chain. A reader keeps the indexes it
  has verified, whose parts never change, and continues them with the new parts only (`continueChainIndex`, the
  `indexes` option of the verification).
- More objects: a part per batch of uploads, at most one a minute per index, and a reader lists the index's folder to
  find the parts.
- The agent must not lose its place in the index: after a restart it reads its index back and resumes it
  (`ChainIndexWriter.resume`). Signatures are deterministic, so a part whose upload failed is stored again with the
  same bytes.
- The rule that an object is written once is the agent's to keep: an agent that uploads a listed object again
  breaks its own index, which the verification reports as `digest-mismatch`. The tests of this step met that case.
- Verifying a stream costs about 3.5 s of CPU per GiB with @noble/hashes, on top of the decryption's 3.8 (ADR 0002):
  a restore of 50 GiB spends about 6 minutes of one core verifying and decrypting, unless it passes the hash of
  `node:crypto`.
- A restore needs nothing outside the repository and the master key: the format and the signatures are documented
  here and in ADR 0009, and the objects open with age.
- Specification, section 4.4, follows this layout; section 6 records that the digest is checked during the stream.

## Amendment of 2026-12-19: the state says when an abandoned database is released

A database the agent abandons stays in its settings, marked abandoned, until its chains are deleted: the agent can
release only what a database it still has the settings of holds for it (ADR 0016, ADR 0017). The state therefore keeps
listing the database, and says when the release is done: `released`, on the database, written only when true, means
that the agent released what the database kept for it (for PostgreSQL, its replication slot) and closed the
database's chains durably. A reader refuses `released` written as false. The procedures that abandon a database wait
for it (ADR 0016).

## Alternatives considered

- **One index object per chain, rewritten at each upload.** Simple to read, but its size grows with the chain: 145 MB
  rewritten and signed every 1.6 seconds at the end of a busy week. It would also be replaced in place, so a reader
  could download it while it changes.
- **A signature in a separate object** (`index` and `index.sig`). Two writes that are not atomic: a reader between
  them sees an index that does not match its signature.
- **The digest of the plaintext.** Checking it needs the chain key, which the server never holds, and every object
  would have to be decrypted to be verified.
- **The digest checked before decryption**, by downloading the whole object first. Twice the reading for a backup of
  several gigabytes, and a full copy on disk before the decryption starts. Checking during the stream costs nothing
  more, and the rule that the stream fails instead of ending gives the same guarantee to whoever waits for its end.
- **Keys that carry the digest** (content-addressed objects). No object could ever be overwritten, but the agent would
  have to encrypt each object to disk before naming it, and the index already names each object by its place.
- **A tree of digests computed by Web Crypto**, as Glacier does, to hash at native speed in the browser. A digest
  that no standard tool checks, for a gain the browser does not need: it never verifies large objects.
- **A canonical form of JSON to sign** (RFC 8785). Signing the bytes as stored needs none, and a reader checks the
  signature before it parses anything (ADR 0009).
- **Keys that carry the engine's positions** to sort segments by name. Positions are opaque and may hold `/`; the
  index gives the order.

## Amendment of 2026-12-21: the inputs of a restore

A restore writes what its download reads, the objects and the engine's lists, to one object of the repository, and
deletes it at its end when its key may; a lifecycle rule of the bucket on `restores/` expires what stays (ADR 0040):

```
restores/<restore>/inputs                           a restore's inputs, outside this format (ADR 0040)
```

`<restore>` is the identifier of its procedure. The object is JSON, neither encrypted nor signed: it holds no secret,
and the job that reads it carries its size and digest, which refuse any other content. Like `interface/`, `restores/`
is outside the format of the chains: the verification does not list it, and `restores` joins the reserved names, so
an agent cannot be named `interface` or `restores`.

## Amendment of 2026-12-28: the current segment uploaded in pieces

Each upload of the current segment held the segment from its start, so that a segment cost the square of the time it
took to fill ([ADR 0060](0060-upload-the-current-segment-in-pieces.md)). An upload may now be a piece, what the
segment gained since the upload before:

- An entry `current-segment` may carry `from`, the position its piece starts at. Without it, the upload holds the
  segment from its start and replaces the uploads listed before it. With it, a reader refuses the entry unless the
  index lists an upload of the same segment, not complete, of the same `start`, whose `end` is exactly `from` and
  whose `encryptedWith` is the piece's; `upload` still grows.
- The index gives a segment listed by pieces as its last whole upload and the pieces after it, oldest first, which a
  restore joins end to end. Each is listed, and becomes stale only once the complete segment replaces it.
- The format version stays 1: a reader of an earlier version of Pitrus refuses an index part with `from`, as any field
  the format does not define. The interface is updated before its agents (ADR 0058, ADR 0059).

## Amendment of 2026-12-28: the state under a new key every sixty states

The agent no longer writes its state over `<agent>/state`: a provider that keeps versions refused the object past a
number of versions, and the agent went silent
([ADR 0061](0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)). State number _s_ goes under
`<agent>/states/<n>`, _n_ being _s_ divided by 60 with ten digits, written over sixty times at most:

```text
<agent>/states/<n>                                  states 60n to 60n + 59 of the agent, signed
```

The document and its format version do not change. A reader takes the state of the highest key that verifies, refuses
a state whose sequence is not one of its key's, and still reads `<agent>/state` when it is there, the higher sequence
winning; `states` joins the names a database cannot take. "An object is written once" holds for every object but the
state, which is no object of a chain.
