# 0023. Alert on failures from the agent and from the interface, each on what it sees

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-20, the procedures of step S16 write the alert format and the schedule, check the platform
  after each run, and the server's calls follow ADR 0028 (see "Amendment" below)
- Amended: 2026-12-20, its delays are settings at these values by default, within bounds (ADR 0031)
- Amended: 2026-12-24, the alerts of the interface say where the database is on the platform (ADR 0055)
- Amended: 2026-12-31, the interface alerts when a bucket does not keep a database as set (ADR 0063)

## Context

The specification (section 3.6) asks for failure alerts only, never a daily message of success, on: a full backup
that fails or is overdue; log interrupted, a gap in a chain, uploads that fall behind; retained log close to its
limit; an unreachable database; a silent agent, through a heartbeat to an external address that alerts even when the
whole server falls with the interface; a failed backup of the tool itself. Step S20 adds an alert when the platform
changes how a protected database starts or runs so that its restore would refuse (ADR 0021).

No single component sees all of it:

- The agent (ADR 0017) sees the database, its log, its backups and its uploads, and already alerted on eight kinds of
  failure. It cannot see itself fall silent, nor the repository after it wrote it, and it holds no Dokploy key: it
  cannot read how the platform starts a database.
- The interface reads the repository (the agents' states, the signed indexes, the listing of the objects) with the
  storage key of its settings, and verifies it against the certification key (ADR 0009). It holds no permanent
  platform key: a key is handed over for a procedure and forgotten after fifteen minutes (ADR 0012, section 6 of the
  specification), so it reads the platform only while a key is there.
- The tool backup belongs to step S21.

What was measured, on 2026-12-19: a verification that sends a request per object (`size` mode of ADR 0008) costs a
request for every segment of every chain, about 1,500 a day and a database with a segment a minute; once a minute, the
interface cannot afford it. The listing of the bucket, which the verification already reads to find unlisted objects,
costs one request per thousand keys.

## Decision

**Each side alerts on what it sees.** The agent alerts on the database, its log, its backups and its uploads; the
interface alerts on the agents it no longer hears, on the repository, and on the platform. Both send through the
alert channel of the settings, shaped by the core.

**Kinds of failure.** The core lists them (`packages/core/src/monitoring/alerts.ts`), each with a neutral sentence:

- from the agent: `database-unreachable`, `capture-failing`, `log-gap`, `log-lost`, `log-retained`,
  `backup-failing`, `upload-failing`, `release-failing` (ADR 0017), and two new ones: `backup-overdue`, when a full
  backup has been due for longer than the shorter of a day and half the full schedule, failing or not;
  `upload-lag`, when the oldest log not yet listed has waited for more than fifteen minutes, except while the
  database waits for its first full backup, whose chain has no stored part yet. `log-retained` keeps its fixed
  threshold of 1 GiB (ADR 0017): a database whose own limit is lower, such as one of 64 MB, drops its log without a
  `log-retained` first, and the agent then alerts `log-lost`;
- from the interface: `agent-silent`, when the interface has seen an agent's state keep the same sequence for fifteen
  minutes, by its own clock (the agent writes one every minute, each with a new sequence); `repository-damaged`, when
  the verification finds an object refused, missing or rolled back;
  `restore-refused`, when the engine can no longer read the start-up the platform gives a protected database
  (`restoredStartup`, ADR 0021), or the database left the platform's network.

**Shape of an alert.** The core shapes the request for the format of the channel: a Discord message with
`allowed_mentions` empty, a Slack message, or the JSON document of ADR 0017 (agent, database's ID and name, kind,
sentence, time). In a chat message, the name of a database keeps letters, digits, spaces and `._()-` only, and
at most a hundred characters, so that a name cannot mention anyone or format the message. An alert never carries an
error's message. The agent reads the format from `PITRUS_ALERT_FORMAT` (`discord`, `slack` or `json`, `json` by
default; another value is named among the settings' problems and the agent exits with the code 2). The interface
will write it next to `PITRUS_ALERT_URL` once it writes the agent's settings (step S16); until then, nothing writes
it, and an agent alerts in JSON.

**Rhythm.** A failure alerts once, then at most every six hours while it lasts. Nothing says that a failure is over,
and nothing is sent when all goes well. A failure that ends and comes back alerts again: one that wavers around its
threshold, as log that waits or an agent late with its state, alerts at each crossing.

- The agent alerts once a failure has lasted five minutes (`capture-failing`, `backup-failing`, `upload-failing`,
  `release-failing`), and at once for `log-gap`, `log-lost`, `log-retained`, `upload-lag` and `backup-overdue`, whose
  thresholds already measure a duration, and for `database-unreachable` after its ten minutes of grace at start-up
  (ADR 0017). An alert counts as sent once the channel took it: refused, it goes again after a wait that doubles from
  thirty seconds to thirty minutes, even once its failure is over, so that lost log is always told. Since when each
  failure goes on, when its alert went and the alerts that wait are kept on the agent's volume (`alerts.json`): a
  restart, such as each redeployment of the agent by a change of its settings, neither sends again the alerts of the
  failures that go on, nor starts their threshold over. That holds after a stop shorter than the threshold, which the
  agent measures from the time of its latest state, kept with its sequence: after a longer one nothing says the
  failure went on, and a failure seen again is a new one, held by its threshold. What it kept of a database no longer
  in its settings goes; the alerts that wait go in any case. Each entry of the file is read for itself, and one the
  agent does not understand, as one a later version wrote, is left out: never a reason not to start. An alert raised
  while another one is being sent goes after it.
- The overdue full backup counts from what survives a restart: the end of the latest full backup plus the schedule,
  or the moment the agent first saw one due (a new database, a break, a request), kept in the database's record. An
  agent that a full backup kills again and again still alerts. A full backup longer than the threshold (a schedule of
  six hours and a backup of four) alerts at each cycle, as "failing or not" says.
- The interface alerts on what it found at a round, keeps in its tool data what it sent and when, and sends again at
  the next round an alert whose sending failed.
- Neither follows a redirection from the channel's address, and neither waits more than fifteen seconds. Which
  addresses the channel may have (`http:`, addresses inside the platform's network) is decided by step S16, in its
  ADR 0028, which adds the check to the server's `postAlert` and to the settings.

**Rounds of the interface.** Every minute, and on demand (at most six times a minute), the interface:

1. lists the repository and verifies it in a new `listed` mode of `verifyRepository`: every document is read and
   checked as before, but an object only has to be in the listing, with no request of its own;
2. reads only what changed since the previous round: the verification's progress (`RepositoryProgress`, the last
   sequence of each agent's state and the parts read of each index) is kept in the tool data, so that a state or an
   index rolled back is noticed across a restart of the interface, and the indexes read are kept in memory;
3. computes the restore window of each database from the chains whose objects are all there, as a restore would;
4. measures the silence of each agent: it keeps, in its tool data, the sequence of each agent's state and when it saw
   it change, by its own clock, so that an agent's clock set wrong neither hides its silence nor makes it silent. An
   agent it sees for the first time, as after it starts without that record, counts from then;
5. alerts on what is failing.

Steps 3 to 5 are one function of the core without side effects, `monitoringRound`: from the verification, the last
checks of the platform and the alerts sent before, it gives what to show, what fails, the alerts due and what to keep.
The server is its shell: its clock, its storage, its tool data and the sending are the ports.

Without a storage or a master key, it does nothing. A storage it cannot read is shown at the top of the overview, with a
link to the storage's settings, and the previous findings stay on screen. Retiring an agent (`retireAgent`) removes it
from the progress, the sightings, the findings and the alerts, so that its documents, kept or deleted afterwards, raise
nothing. No procedure retires an agent yet: the step that removes an agent (S19) will call it, with the deletion of its
chains.

**The platform, while a key is there.** `checkDatabases` reads each protected database through a platform session, asks
the engine whether it reads its start-up, and keeps the answer with its time. Each database is checked for itself: one
the platform cannot read is reported to the caller and keeps its previous answer, with its time, while the others are
checked; the answer about a database gone from the platform is forgotten. An answer lives only as long as its agent's
state reports the database as protected, not released: once its protection is removed, each round forgets it, so that a
refusal does not alert forever. An agent that has not written its state yet keeps its answers. No procedure of the
server holds a platform key yet: the procedures that will (the protection of a database and the gestures on the agent,
step S16) will call it, and until then `restore-refused` cannot leave from the product. The screen shows when it was
last checked, and a refusal alerts at every round until the next check says otherwise; `checkReadiness` of the core
gives the answer from what the platform describes. It asks the engine for the start-up as a restore would create the
copy (`restoredStartup`, step S11): with the original's image and the place where its container mounts its data volume.
An image whose entry point the engine does not know, or a data directory outside the volume a restore fills, is refused
there, and so alerts. Nothing else is inferred from the name of the image: a tag does not surely say a version, the
agent reads the version of the live database, and a new major version only starts a new chain, which a restore follows
with the image of its family.

**On screen.** The overview shows, for each agent and each database: the restore window in local time, the last full
backup, the uploads (how far behind, and the last one), the log held, whether a restore was found possible and when;
then the failures the interface found, the number of objects the verification refused, the time of the last round, and a
button that runs one now. The failures an agent finds go from the agent to the channel: its state does not carry them
(that would change the repository's format, ADR 0008, which v1 does not), so the screen never says that there is no
failure at all, only none the interface found, and that the agents send theirs to the channel. What the state does
publish is shown, and warned past the agent's own thresholds: uploads more than fifteen minutes behind, once the newest
chain of the database holds a full backup (the agent alerts no lag before), more than 1 GiB of retained log, sizes shown
in binary units as the threshold. The age of the last full backup is compared with its schedule once the interface knows
each database's schedule, which it writes with the protection of a database (step S16). A round on demand is a round
like the others: it sends the alerts due and keeps what it sent; it changes no setting and no key, and needs no
confirmation.

**Where the interface's alerts leave from.** Once the server is deployed next to the agents (S22), its alerts will
leave from the server itself, through the channel of its settings. Until then, the trial of this step (`pnpm --filter
@pitrus/live monitoring`) runs the rounds on the person's machine, with the same functions of the core but a shell of
its own (`apps/live/src/interface-round.ts`: no tool data, no retired agents, JSON only), and relays their alerts to
the receiver through a job on the agent's image, which prints neither the address nor its token. The server's own
path (its tables, the sending again of a failed alert, the channel's format, `checkDatabases`) is proved on the test
Dokploy by step S23.

**Heartbeat.** The agent sends it after each state (ADR 0017). It is the only guard when the server of the interface
falls; the interface's `agent-silent` covers an agent that stops while the interface runs.

## Consequences

- The interface needs the storage key it already holds, and nothing more. Its rounds cost a listing of the bucket a
  minute, and the reading of what changed.
- A deleted object shows within a minute, a corrupted one does not: `listed` trusts the listing. The `digest` mode
  stays for a deep verification, before a restore and in the trials.
- A change of start-up made between two procedures is seen at the next procedure only: the interface reads the
  platform while it holds a key, never otherwise. The protection of a database (S16) checks it before any emergency.
- An alert of the interface needs the interface up. The external heartbeat stays necessary.
- The kinds of failure are part of the JSON document a receiver reads: adding one is compatible, renaming one is not.

## Alternatives considered

- A permanent read-only platform key in the interface, to check the start-up every minute: refused by the security of
  the specification (section 6), which keeps no Dokploy key at rest.
- The agent checking the start-up: it holds no Dokploy key, and must not.
- A request per object at every round: its cost grows with the history; a deep verification on demand serves better.
- Sending alerts only from the agent: it cannot report its own silence, nor a repository damaged after it wrote it.
- A message when a failure is over: the specification sends failures only; the screen shows the current state.

## Amendment of 2026-12-20: the procedures of S16

Step S16 writes the agents' settings and holds the platform key during its procedures. What this record left to it:

- **The alert format.** The procedures write `PITRUS_ALERT_FORMAT` next to `PITRUS_ALERT_URL` in each agent's settings,
  from the channel of the settings: an agent alerts in the channel's format, and in JSON only when no channel is set.
- **The addresses.** ADR 0028 settles which addresses the channel may have. The settings check the channel's address and
  the storage's endpoint when they are saved, and the server's own calls check them again at every connection: the
  monitoring reads the storage, and posts its alerts (`guardedFetch`), under the server's rule, which refuses the
  machine's own addresses but in development.
- **The platform, after each procedure.** Each run of a procedure (installing an agent, protecting a database,
  deactivating it) calls `checkDatabases` once it is over, whatever it came to, while the session that ran it still
  holds the platform key, for every database in protection. In manual mode the server holds no key and reads nothing of
  the platform. `restore-refused` now leaves from the product.
- **Overdue full backups.** The procedures write the schedule in each agent's settings (`AGENT_SCHEDULE`, the core's
  `DEFAULT_BACKUP_SCHEDULE`; the person sets none in v1). For each database the interface protects, the overview warns
  (`backup-overdue`) once its latest full backup ended longer ago than the interval and the agent's margin
  (`backupOverdueAfter`: a day, or half the interval when shorter). The agent counts from the same end of the same
  backup, so the screen never warns before the agent alerts. The agent alerts on it; the interface only shows it. A
  database the interface does not protect, or released, is not compared.

## Amendment of 2026-12-24: where the database is

Two databases may have the same name. An alert of the interface about a database says where the platform shows it, once
Pitrus read it: after the name in a chat message, each part cleaned as the name is, and under `databasePlace` in the JSON
document ([ADR 0055](0055-tell-databases-of-the-same-name-apart-by-their-place.md)). The agent's alerts do not change.

## Amendment of 2026-12-29: an agent that writes during a round

On 2026-12-29, an installation in production sent one `repository-damaged` at 05:44:22 UTC, for an agent whose
backups went on. The overview showed no failure afterwards, and nothing said which object the round had found: the alert
names none, the screens show the last round only, and the log said that the alert was sent, no more. The issue itself is
therefore not known. The most likely cause was reproduced in a test:

- A round lists the bucket, then reads the state of each agent. The agent stores a part of an index, then the state that
  counts it, each about once a minute. When both land after the listing went past that index and before the state is
  read, the state counts one part more than the listing holds, and the round reports the index as `rolled-back`; for a
  chain that has just started, as `missing-index`. The next round finds nothing wrong.
- The longer the listing takes, the more often both land there: it grows with the bucket. That round took up to seven
  seconds, by the time its alert was sent.

**What the listing lacks is read by its key before it is reported.** When the listing holds fewer parts of an index than
the agent's state or the previous round counted, or no part of a chain the state counts, the verification reads the
parts that follow by their keys. They must continue the index as the listing holds it, and be signed by the agent. When
they are all there, nothing is reported. The first one missing ends the reading: an index rolled back or deleted costs
one request more, and is reported at the same round as before. A part refused, or listed and then gone, is reported as
before, without this reading.

The report keeps the index as the listing holds it, since the objects of the later parts cannot be checked against a
listing older than they are: the next round reads them. The progress keeps the count of the state, so that a part gone
since is noticed.

**The log of the interface names each issue**, by its kind and its key (`The verification found: missing-object
<key>`), at the round that first finds it, then once it is no longer found. A round names at most twenty, and counts the
others. Keys hold identifiers of Pitrus and names of log segments, never a secret. The issues the retention explains, and
those of the agents retired, are neither alerted on nor written.

Considered and left out:

- Alerting only on what two rounds in a row find. It delays the alert of a real deletion by a minute, and hides what
  one round alone finds instead of reading it right.
- Reading the states before the listing. The keys of the states come from the listing (ADR 0061): it takes one more
  listing for each agent, at every round.
- Confirming each object the listing lacks with a request of its own. Where the bucket's rules expire the backups, the
  indexes list them for ever: it would take a request for each, at every round. An object is stored before the part that
  lists it, and only a backup is listed before its index: a false `missing-object` takes a backup, and the part that
  lists it, both stored between the two pages of the listing where the one ends and the other begins.

## Amendment of 2026-12-31: a database not kept as set

The interface alerts a new kind, `retention-mismatch`, for a database with a kept duration of its own that the bucket has
not kept as set for 24 hours ([ADR 0063](0063-keep-a-database-for-less-than-the-others.md)). Adding a kind is compatible.
