# 0035. Protect the history with keys Pitrus checks and lifecycle rules it guides

- Status: accepted
- Date: 2026-12-20
- Amended: 2026-12-21, a change that lets Pitrus delete more is confirmed by the name of each database that would lose
  backups, no longer by the bucket's (see "Amendment" below)
- Amended: 2026-12-31, rules and deletions per database, and the rules held before explain too (ADR 0063)
- Amends: ADR 0010 (the newest chain of a database abandoned; a deletion cut short), ADR 0032 (what starts the 24
  hours before Pitrus deletes)

## Context

Section 6 of the specification gives the person three choices of retention: lifecycle rules set in the bucket, with
keys that can only write; Pitrus deleting with a key that can, while every page warns that the history is not
protected against erasure; or nothing deleted. In every case Pitrus never deletes a bucket nor turns its versioning
off, and each agent gets a key limited to its folder when the provider allows it. ADR 0010 computes the retention in
the core and ADR 0012 keeps the storage's secret key in the tool data; step S19 of the v1 plan makes the three choices
work on a real bucket.

What the choices need that nothing did yet:

- **Knowing what a key can do.** The choice is a statement of the person; the key is what the provider gave. A key
  meant to only write may delete, and the warning must hold for as long as Pitrus can delete, whatever was chosen.
- **Lifecycle rules that Pitrus cannot set.** With them, Pitrus's keys only write, so they cannot write the bucket's
  rules either. Pitrus can only give the rules and read back what the bucket holds, when its key may read it.
- **Running the deletions.** `chainsToDelete` gives what Pitrus deletes; something must run it, without deleting as a
  side effect of a change of settings (ADR 0012), and without the next verification reporting the deleted chains as an
  attack.
- **Telling a deletion by the retention from an attack.** `removedByRetention` dated each object as early as its index
  allows, which suits foreseeing an expiry but explains an absence too soon: an object the bucket could not have
  expired yet passed for an expired one (review of S05).
- **The chains of a database nobody writes any more.** `chainsToDelete` never deletes the newest chain, so a database
  deactivated, or an agent retired, kept its last chain for ever, and section 7 of the specification removes such a
  database from the agent's settings only once its chains are deleted.
- **An old chain left open.** An open chain is kept, and every chain after it: one the agent never closed stops every
  deletion after it, silently.
- **A store to prove the keys on.** The keys of the test bucket wait for the person (lock V10). Garage, which the
  integration tests of S09 use (ADR 0018), has neither versioning nor rights by folder.

What was run, on 2026-12-20: the unit tests of the core and of the adapter, against the S3 server faked in memory;
`pnpm --filter @pitrus/storage-s3 test:integration` against SeaweedFS 4.58 in Docker: a key that only writes is refused
the deletion (403) and the object stays; an agent's key is refused writes outside its folder and deletions; a key that
may delete erases in a bucket without versions, and only adds a delete marker in a bucket that keeps versions when it
may not delete versions; the lifecycle rules of the guide, set by an administrator, are read back by the interface's
key equal to the guide and accepted by the review; a bucket's default object lock is read back. The same checks are
written for the test bucket and skipped until the keys of V10 are given.

## Decision

### Checking the key

- The adapter checks what the interface's key may do by deleting a key that holds no object, `.pitrus-key-check` at
  the top of the installation's folder, whose name no agent can take. Refused with `AccessDenied` (403), the key does
  not delete. Accepted, it does; a bucket that keeps versions then answers with a delete marker, which the check
  deletes by its version: accepted, the key erases versions too; refused, what it deletes stays as a version. Nothing
  is written, and the marker left when the key cannot delete versions is never listed. A 405 or 501 tells nothing; any
  other refusal (a clock too far off, a signature or a key the storage does not accept) fails the check.
- The adapter also reads, where the key may, the bucket's versioning, its default object lock, and its lifecycle
  rules, in the neutral terms of the core (`StorageInspection`, `BucketRule`). A setting it may not read
  (`AccessDenied`) is left undefined, never guessed; a bucket that does not exist (`NoSuchBucket`) fails the check,
  and never reads as a bucket without the setting.
- The server checks when the storage is saved with another place or key, once a day, at the next round after a check
  that failed, and when a person asks. It keeps the last result with the place and the key it checked (never the
  secret): a check that fails keeps what the last one of the same place and key found, marked failed, and a result of
  another place or key counts as no check.

### The warning

- The history is unprotected (`historyExposure`, `historyUnprotected`) when Pitrus deletes, as the person chose; and,
  whatever the choice, until a check that concluded proves that the key may not delete: when no check concluded yet,
  or the checks never told whether the key deletes (`key-unchecked`); when the last one found that the key erases, or
  deletes without telling whether the bucket keeps what it deletes (`key-erases`); and when the bucket keeps no
  versions, where a key that only writes still erases an object by writing over it (`overwrites`), or when the check
  could not read whether it keeps them (`versioning-unread`). A key whose deletions the bucket keeps as versions it
  cannot delete leaves the history protected, its deletion having proved that the bucket keeps versions. A check that
  failed never proves anything.
- The banner says so on every page, and the overview says it next to the alerts, with what the check found.

### Lifecycle rules, guided and read back

- The agent tags each object with its place (`pitrus-place`) when the settings choose lifecycle rules (ADR 0010, ADR
  0017). The guide gives one rule per place that may expire, backup, basis, segment and current segment, under the
  installation's folder: they expire once the kept duration, one schedule of full backups and a day have passed
  (`lifecycleDays`), so that a restore to any instant of the kept duration stays possible. Each rule also deletes the
  versions no longer current after seven days in a bucket that keeps them: long enough for an alert to be read when a
  stolen key overwrites objects, short enough not to bill expired backups for long. Object lock is what protects
  against an overwrite for good. A last rule, on the folder alone since it takes no tag, abandons the uploads in parts
  left incomplete after three days: a key that cannot delete cannot abandon one, and the agent never counts on it.
- Pitrus shows the rules as the JSON of `put-bucket-lifecycle-configuration`, which most S3-compatible storages take,
  and the access policy each key needs, in the language of AWS IAM: to list, read and write its folder, to tag when
  lifecycle rules select by tag, to read the bucket's settings for the interface's key, and to delete only when
  Pitrus deletes; without deletion the policy denies it outright, and it always denies every change of the bucket.
  The person adapts them to the provider. Some providers limit a key to a group of buckets rather than one, and
  check the bucket's own policy too: the guide says to give the bucket a group of its own and to set the same rights
  in the bucket's policy.
- The review (`reviewLifecycleRules`) reads the rules the bucket holds against the installation: a rule without a tag
  on its folder takes whole chains and the agents' documents; a rule on indexes, sealed keys or states is refused; a
  rule shorter than the kept duration needs, a place no rule expires, a bucket that keeps versions without a rule to
  delete them, and a rule Pitrus does not read are reported. The rules of the tool backups' folder are left to ADR 0032. The window that remains is computed with the rules as read (`remainingWindow`).

### Pitrus deleting

- The server deletes after a round of the monitoring, from the chains that round verified and the objects it
  refused, only when Pitrus deletes, once a day as it deletes the tool backups (ADR 0032), and never in the 24 hours
  after the storage was last saved with another choice, another kept duration or another place (address, bucket,
  prefix), nor in the 24 hours after a restore of the tool data, which brings back settings older than the server's.
  One function of the settings (`deletingSince`) gives that moment to both, so that a change of the kept duration also
  holds the tool backups' own deletions for 24 hours (this amends ADR 0032, which started the 24 hours at a change of
  mode only).
- A change of settings deletes nothing itself. One that lets Pitrus delete more than the settings saved (`deletesMore`:
  Pitrus deletes after it and did not before, keeps less, or deletes at another place) is confirmed by typing the
  bucket's name before it is saved. The settings alone decide, never what the server knows of the chains, so that a
  change saved before the first round since a start, or with a database whose engine the interface lacks, asks too.
  What it would delete beyond the established choice, and the window it would lose, are shown with the confirmation,
  with a note when the chains are not all known yet.
- Each chain is recorded, with the keys of its objects, before its first object goes, then deleted in the order
  `chainsToDelete` gives, its full backup first, each key whether or not it is still there. A run first finishes the
  chains an earlier run began, whatever `chainsToDelete` says now: cut short between two parts of its index, a chain's
  index would read like an open chain, which blocks every deletion after it. A chain recorded but intact, its full
  backup still there by the round's verification, lost nothing: its record goes at that round, so that the settings of
  the moment decide it again, a change of settings shows it, and the absence of one of its objects alerts again. The
  run checks it too, in the bucket: it resumes only a chain whose full backup is gone, and keeps the record of any
  other without deleting anything, for a round that cannot read the agent. A recorded chain counts no more in what the retention
  computes, and the progress the verifications keep forgets it. The settings are read again before each chain: once
  Pitrus no longer deletes, or the settings changed, the run stops. A refusal of access (`AccessDenied`) stops it as
  refused, any other failure as a failure of the storage. A chain done is forgotten once its agent's state, read by a
  round, no longer names it; a round that could not read the state forgets nothing.
- A database deactivated, and every database of an agent retired, is abandoned: its newest chain is no longer kept for
  itself, and every chain goes once no instant of the kept duration needs it (this amends ADR 0010, which always kept
  the newest chain and the newest that restores). An old chain left open (`blockingChains`) is shown on the overview.
- In the v1, an agent is retired by one gesture: the clean-up of its installation, which frees its server for a new
  agent. It calls `MonitoringService.retireAgent`, which records the agent in the monitoring's list of agents retired,
  the list the monitoring and the retention both read, and marks it retired in the registry in the same transaction.
  Retiring an agent without replacing it is left out of the v1 (specification, section 9.2).

### Explaining absences

- After each verification, the server explains with `explainAbsences` the absences the retention accounts for: every
  absence of a chain Pitrus recorded (an object, its index, or its index cut short), whatever the choice now; and,
  with lifecycle rules, the objects the bucket's rules may have expired, computed on the chains the previous
  verification accepted and those the latest one read, whose indexes still list the objects gone, so that the first
  round after a start explains them too. A chain Pitrus would delete but did not record (in the 24 hours after a
  change, or with a key refused) is never explained: its absence is an attack or a fault. The absences explained stay
  unusable for the window, but are neither shown as damage nor alerted on.
- An object counts as expired by a rule only once its latest possible creation is older than the rule's age: the
  index part that first listed it records when it was written (`ListedObject.listed`), the agent stores an object
  before it lists it, and an hour covers the storage's clock running ahead of the agent's (`STORAGE_CLOCK_MARGIN`).
  The window that remains is still foreseen with the earliest dates.

### Never changing a bucket

- Every request of the adapter goes through `neverChangeTheBucket`: on the bucket itself, only readings; and no
  request that writes or deletes carries a parameter but those of an upload in parts and the version of the delete
  marker the check made. A test reads the source of every package and application for the names of the requests that
  delete a bucket or set its versioning, rules or lock, outside the policy that denies them by name.

### An agent's own key

- An agent may get its own key, limited to its folder, when the provider allows it: the person creates it with the
  policy Pitrus shows, and gives it on the agent's page. The server keeps it as it keeps the storage's (ADR 0012), and
  writes it in the agent's settings instead of the interface's at the next procedure on the agent. Without one, the
  agent takes the interface's key, as before. The keys of the agents are dropped when the storage goes to another
  address or bucket: they are limited to their folder of the old one.

### Testing

- `pnpm --filter @pitrus/storage-s3 test:integration` runs the keys and the bucket's settings against SeaweedFS
  (Apache-2.0, maintained, its repository active on 2026-12-20), the image `chrislusf/seaweedfs` pinned by the digest of its
  multi-architecture index. It has IAM users with access policies in the language of AWS, rights by folder,
  versioning, object lock and lifecycle rules with tag filters, all set from `weed shell`. One container serves every
  test, each test in its own bucket.
- `test/bucket-keys.integration.test.ts` runs the checks of the keys on a test bucket of its own at the provider of
  the test bucket (lock V10), with versioning on, under `pitrus-v1/s19/`: a key that only writes, and must read the
  bucket's versioning, object lock and lifecycle rules, and a key that may also delete. The person sets the lifecycle
  rules by following the guide, which is also its trial; the check changes none of the bucket's settings.

## Consequences

- The warning follows the key, not only the choice: a key that can delete shows it, even with lifecycle rules chosen.
- The check deletes a key that holds no object: a provider that logs deletions logs one a day; a bucket that keeps
  versions keeps a delete marker a day when the key cannot delete versions, which a rule on versions no longer
  current removes.
- Lifecycle rules need the agent to tag, and its key the right to tag. Indexes, sealed keys, states and certificates
  are never expired: they stay, small, and the agent's state keeps the chains whose index stays.
- The interface's key needs the right to read the bucket's settings for the review; without it, the review says
  that it could not read them, and the window is computed without rules.
- An absence whose object was listed in a chain the previous verification did not see (a takeover) is not explained:
  it is alerted on once, then the chain's index tells what remains.
- SeaweedFS is a second image for the integration tests of the adapter, about 800 MB, kept beside Garage, which runs
  the contract of the port.

- Not done in this step, and noted for later: the check reads the interface's key at the top of the installation's
  folder only, so a policy that lets it delete in the agents' folders alone reads as a key that does not delete, and
  an agent's own key is never checked; a default object lock is not counted, so a check may warn of a key whose
  deletions the lock keeps (a false alarm, on the side of prudence); the banner follows the check the saving of the
  storage starts only once the page is read again; a database abandoned loses the guard of its newest chain that
  restores, which a switchover or a takeover by a new agent (step S12) must keep in mind. And a chain recorded whose
  deletion failed at its first object, then whose full backup someone else deletes, no longer reads as intact: its
  record stays, the absence passes for a deletion of Pitrus without an alert, and a later run finishes the chain
  whatever the settings. Nothing restorable is lost, since a chain without its full backup restores nothing; only the
  alert is missing. A way for later: record that Pitrus deleted the first key before going on to the next.

## Alternatives considered

- **Trusting the choice alone for the warning.** A key with more rights than the choice needs would leave the
  history exposed with nothing on the screen.
- **Writing then deleting an object to check the key.** A key that only writes would leave an object behind each
  time, and object lock would keep it.
- **Setting the lifecycle rules from Pitrus.** It needs a key that can change the bucket, which is the right the
  choice of lifecycle rules takes away from Pitrus.
- **Explaining an absence by the earliest date of its object**, as before. An object deleted by someone a day before
  the bucket could have expired it passed for an expiry.
- **A record of the deletions in the bucket**, rejected by ADR 0010: a key that can delete could rewrite it. The
  record of the deleted chains lives in the tool data, and explains only chains whose deletion the server ran.
- **MinIO for the tests.** Its repository was archived in 2026 and its community images are no longer published.
  **Versity's gateway** documents no lifecycle rules; **RustFS** documents neither rights by folder nor object lock;
  **Ceph** has no maintained single-container image.

## Amendment of 2026-12-21: each database that would lose backups is named, not the bucket

The bucket's name confirmed little: every backup of the installation, of every database, is in the same bucket, and
typing it said nothing of what would go. The maintainer decided that a deletion is confirmed by the exact name, or the
exact path, of what it deletes, and, when several databases lose backups, by each name.

- A change of the settings that lets Pitrus delete more (`deletesMore`, unchanged) is confirmed by typing the name of
  each database that would lose backups, as the screens name it, each in its own field of the dialog that already
  shows, database by database, the chains it would delete and the window it would no longer restore.
- When the server cannot tell which databases would lose backups (before a round verified the repository since a
  start, at another place, or without the engine of a database), the path of the installation in the bucket is typed
  instead, `<bucket>/<prefix>`: what the deletions could reach.
- When no database would lose any, nothing is typed. The 24 hours before any deletion and the warning on every page
  still hold, so that nothing goes at once.
- The server computes the names itself (`confirmationNames`, from the same preview as the dialog) and checks those
  typed, in any order, each once; a preview that changed between the dialog and the save is refused, and saving again
  shows the new one. The audit log records that the names were typed, never the names.
- The dialog opens only when Pitrus deletes: lifecycle rules and nothing deleted never ask for it.
- The tool backups follow their own retention (ADR 0032), which no change of these settings shortens: they are not in
  the preview, and never named.

## Amendment of 2026-12-26: an object written when the storage is saved

[ADR 0057](0057-let-each-person-choose-how-they-sign-in.md) has the server write a small object at one fixed name, then
read it back, before it saves a new place or a new key of the storage: a first visit must not end on a storage that
refuses the backups. The object stays, since a key that only writes cannot delete it. The check of the rights this
record describes, run every day, still writes nothing.

## Amendment of 2026-12-28: a rule for the agents' states

The agents write their state under a new key every sixty states ([ADR 0061](0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)): the newest key of an agent that writes is less
than a minute old, so a rule on the states takes only the keys superseded, or the last state of an agent silent as long
as its backups are kept. The guide adds `pitrus-state`, on the place tag `state`, with the days and the versions of the
other rules. The review no longer refuses a rule on the states, reports them among the places no rule expires when none
does, and counts as the agents' documents only their certificates.

## Amendment of 2026-12-31: a kept duration of a database's own

[ADR 0063](0063-keep-a-database-for-less-than-the-others.md) changes four points:

- The guide adds rules limited to the folder of each database kept for less, and the review says, by database, those
  missing, too long or too short. With Pitrus deleting in a bucket that keeps versions, the guide gives the rule that
  deletes the versions left.
- An absence is explained by the rules the bucket held before too, not only by those it holds now.
- The bucket is read once an hour, not once a day, while it does not keep such a database as set.
- Pitrus deletes nothing of a database in the 24 hours after its own duration changed, and a shorter one that would make
  it lose backups is confirmed by typing its name.
