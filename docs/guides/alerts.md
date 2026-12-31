# Respond to an alert

Pitrus alerts on failures only: never with a message when all is well, and never with a message that a failure is
over. Its alerts go to the alert channel of **Settings** ([install, step 7](install.md#7-enter-an-alert-channel)).

Two sides send them, each on what it sees. Each agent alerts on its databases: their log, their backups and their
uploads. The interface alerts on the agents it no longer hears, on the bucket, on how Dokploy runs the protected
databases, and on its own tool backups. A third guard, the [heartbeat](#the-heartbeat), warns you when the whole
server is down, Pitrus with it.

## The alerts at a glance

| Alert                                           | What it means                                                          | The first thing to do                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------- |
| [`database-unreachable`](#database-unreachable) | The database does not answer the agent.                                | Check that the database runs in Dokploy.                |
| [`capture-failing`](#capture-failing)           | The agent cannot follow the database's log.                            | Read the agent's log in Dokploy.                        |
| [`log-gap`](#log-gap)                           | The log has a gap: some minutes cannot be restored.                    | Nothing to repair: the agent takes a full backup.       |
| [`log-lost`](#log-lost)                         | The database dropped log it kept for the agent.                        | Find why the agent fell behind.                         |
| [`log-retained`](#log-retained)                 | The database keeps more than 1 GiB of log for the agent.               | Check the uploads, before the limit of 2 GiB.           |
| [`backup-failing`](#backup-failing)             | A backup of the database keeps failing.                                | Read the agent's log in Dokploy.                        |
| [`backup-overdue`](#backup-overdue)             | No full backup ended for longer than the schedule allows.              | Look for `backup-failing`, and read the agent's log.    |
| [`upload-failing`](#upload-failing)             | Uploads to the storage keep failing.                                   | Check the storage and the agent's storage key.          |
| [`upload-lag`](#upload-lag)                     | Log waits more than 15 minutes to be uploaded.                         | Check the storage and the agent's log.                  |
| [`release-failing`](#release-failing)           | The agent cannot release a database it no longer protects.             | Check that the database runs and answers.               |
| [`agent-silent`](#agent-silent)                 | An agent has not written its state for 15 minutes.                     | Check the agent's server and its service in Dokploy.    |
| [`repository-damaged`](#repository-damaged)     | The check of the bucket found objects refused, missing or rolled back. | Check the rules of the bucket, and who can write in it. |
| [`restore-refused`](#restore-refused)           | A restore of the database would be refused, as Dokploy runs it now.    | Undo the change of its image, start-up or network.      |
| [`tool-backup-failing`](#tool-backup-failing)   | The backups of Pitrus's own data keep failing.                         | Open **Tool backups** on the **Overview**.              |
| [`retention-mismatch`](#retention-mismatch)     | The bucket does not keep a database for the duration set for it.       | Set the rules Pitrus gives, or read why it stopped.     |
| [Heartbeat](#the-heartbeat)                     | The agent stopped calling your heartbeat address.                      | Check the server, in Dokploy or at your host.           |

## Read an alert

In Discord or Slack, an alert has three lines, in English whatever the language of the interface: a sentence that says
what fails, the one this guide quotes under each alert; where it fails, a database and its agent, an agent, the
interface or the repository; then the kind of the alert and its time, in UTC. For example:

```text
Pitrus: The database does not answer.
On database orders (<database>), of agent <agent>.
database-unreachable, 2026-12-23T08:15:00.000Z
```

An alert Pitrus itself sends also says where the database is in Dokploy, its project and its environment, once it read
them: `On database orders (<database>), in Storefront / production, of agent <agent>.` An agent does not know it: when
two databases have the same name, the identifier its alert gives (`<database>`) is the one in the address of the
database's **Restore** page.

In JSON, the same comes as fields: `kind`, `agent`, `database`, `databaseName`, `databasePlace`, `message` and `time`.
The kind names a section of this guide. An alert never carries an error message: the log of the agent, or of Pitrus, says more.

An alert goes once, then at most every six hours while its failure lasts. A failure that ends and comes back alerts
again. An agent sends an alert again until the channel takes it, and keeps what it sent on its volume: a restart
neither repeats an alert nor loses one.

> [!NOTE]
> No message says that a failure is over. The **Overview** shows the current state: the failures the interface finds,
> under **Failures**, and what each agent's state publishes (the restore window, the last full backup, the uploads and
> the retained log), flagged past the agent's thresholds. The failures an agent finds go to the channel only.

## Alerts of the agent

The agent alerts once a failure has lasted five minutes. It alerts at once for `log-gap`, `log-lost`, `log-retained`,
`upload-lag` and `backup-overdue`. Its log is in Dokploy, in the agent's service on the database's server, named
`pitrus-…`.

### `database-unreachable`

"The database does not answer." The agent cannot connect to the database. When the agent starts, as after a restart
of the server, it first waits ten minutes for its databases before it alerts.

- **Meanwhile**: the agent takes no log and no backup of the database. It keeps trying.
- **Check**: in Dokploy, that the database's service runs, and what its logs say. Check that the database is still on
  Dokploy's network: the agent reaches it there.
- **Ends**: when the agent reaches the database again.

### `capture-failing`

"The capture of the database's log keeps failing." The database answers, but the agent cannot follow its log.

- **Meanwhile**: the database keeps its log for the agent, up to 2 GiB (see [`log-retained`](#log-retained)). The
  restore window stops at the last log uploaded.
- **Check**: the agent's log, which says what fails. Check that the database still runs with the start-up settings
  and the connection rules Pitrus added when it protected it (see
  [what protecting does](protect.md#what-protecting-does-on-dokploy)).
- **Ends**: when the capture works again.

### `log-gap`

"The database's log has a gap: a restore cannot reach every moment until the next full backup." A part of the log
does not follow the part before it.

- **Meanwhile**: the agent takes a full backup at once, which starts a new chain. The page **Restore** shows the gap:
  a minute in it cannot be restored.
- **Do**: nothing repairs the gap. Look at what happened to the database at that time.
- **Ends**: when the full backup ends.

### `log-lost`

"The database dropped log it held for the agent: the chain is broken until the next full backup." The database kept
more log for the agent than its limit, 2 GiB, and dropped what was past it.

- **Meanwhile**: the agent uploads what it still holds, follows the log again from what the database holds now, and
  takes a full backup. The minutes between cannot be restored.
- **Do**: find why the agent fell behind: it was stopped ([`agent-silent`](#agent-silent)), its uploads failed
  ([`upload-failing`](#upload-failing)), or the database wrote log faster than the agent uploaded it.
- **Ends**: when the full backup ends.

### `log-retained`

"The database holds a large amount of log for the agent, close to its limit." The database keeps more than 1 GiB of
log for the agent. The **Overview** flags its **Retained log** too.

> [!WARNING]
> The database keeps at most 2 GiB of log for the agent (`max_slot_wal_keep_size`, which protecting sets). Past it, the
> database drops the log, and the minutes from then to the next full backup cannot be restored
> ([`log-lost`](#log-lost)). Act before.

- **Meanwhile**: the log takes disk space on the database's server.
- **Check**: the agent's uploads ([`upload-failing`](#upload-failing), [`upload-lag`](#upload-lag)), the storage,
  and the agent's log. A large write, such as a [copy back](switch-over.md#copy-back), raises it for a while.
- **Ends**: when the database keeps less than 1 GiB for the agent.

### `backup-failing`

"A backup of the database keeps failing." A full or an incremental backup fails, again and again.

- **Meanwhile**: the agent tries again. If full backups keep failing, [`backup-overdue`](#backup-overdue) follows.
- **Check**: the agent's log, which says what fails.
- **Ends**: when a backup succeeds.

### `backup-overdue`

"No full backup of the database ended for longer than its schedule allows." The agent takes a full backup every 7
days, and an incremental backup every day. It alerts when a full backup has been due for a day and none ended: 8 days
after the last one. The **Overview** marks the **Full backup** as overdue.

- **Meanwhile**: the log is still uploaded, and the restore window goes on. A restore takes longer: it replays all
  the log written since the last backup.
- **Check**: look for [`backup-failing`](#backup-failing) alerts, and read the agent's log.
- **Ends**: when a full backup ends.

### `upload-failing`

"Uploads to the storage keep failing: the backups fall behind." The agent cannot write to the bucket.

- **Meanwhile**: the agent keeps the log it received on its volume, up to 1 GiB, then stops taking more. The database
  keeps the rest, up to 2 GiB (see [`log-retained`](#log-retained)). The restore window stops at the last upload.
- **Check**: that the storage answers from the database's server, and that the agent's key still works at the
  provider. **Agents** shows which **Storage key** each agent uses: **Its own**, or **The interface's**. A new key
  reaches the agent at its next procedure, as the screen says. If Pitrus cannot read the storage either, the top of
  the **Overview** says so.
- **Ends**: when the uploads succeed.

### `upload-lag`

"The database's log waits too long to be uploaded: the restore window falls behind." The oldest part of the log not
yet uploaded has waited for more than 15 minutes. The **Overview** shows the lag under **Uploads**, flagged **Uploads
behind**. A database that waits for its first full backup does not raise it.

- **Meanwhile**: the restore window lags behind the database.
- **Check**: [`upload-failing`](#upload-failing) alerts, the storage, and the agent's log.
- **Ends**: when the lag falls under 15 minutes.

### `release-failing`

"The agent cannot release what the abandoned database holds for it." A database was deactivated, or left by a
[repoint](switch-over.md#repoint). The agent closed its chains, and now fails to release what the database keeps for
it: its log, through a replication slot.

- **Meanwhile**: the agent keeps trying. The database keeps its log for the agent, up to 2 GiB, and the procedure that
  let it go waits for the release.
- **Check**: in Dokploy, that the database runs and answers.
- **Ends**: when the agent has released the database.

## Alerts of the interface

The interface checks the bucket every minute (**Check now** checks at once), and sends its alerts itself. They need
the interface up: when its server is down, only the [heartbeat](#the-heartbeat) warns.

### `agent-silent`

"The agent has not written its state for too long: it, its server or the storage may be down." The agent writes its
state every minute; Pitrus has seen it unchanged for 15 minutes, by its own clock. The **Overview** shows the agent
silent under **Failures**, and the restore window of its databases stops.

- **Meanwhile**: a stopped agent takes no log and no backup. Its databases keep their log for it, up to 2 GiB each.
- **Check**: in Dokploy, the server of the agent, then the agent's service: whether it runs, and what its log says.
  An agent that runs but cannot reach the storage is silent too. When the storage refuses its state, its log says
  `The state could not be written`, then what the provider answered. An agent of an earlier version than Pitrus may
  have written its state over a single object, which a storage that limits the versions of an object ends up refusing:
  [update it](install.md#update-the-agents). If it was just
  [updated](install.md#update-the-agents), go back to its former version from the page of the update.
- **Ends**: when Pitrus reads a new state of the agent.

### `repository-damaged`

"The verification of the backups found objects refused, missing or rolled back." An object of the bucket is missing,
does not verify, or is an older version of what Pitrus read before.

- **Meanwhile**: the restore window counts only the chains whose objects are all there.
- **Check**: the log of Pitrus in Dokploy, which names each object and what is wrong with it, after
  `The verification found:`. Then, in **Settings**, **Storage**, **Protection of the history**: what the storage key may
  do, the bucket's versioning, and **What the rules of the bucket break** (a lifecycle rule that deletes too early, for
  example). With versioning on, and a key that cannot erase versions, a deleted object stays at the provider as an
  earlier version.
- **Do**: if neither a rule nor a person of yours explains it, someone else may hold a storage key. Replace the keys
  at the provider, as after a compromise (see
  [recover Pitrus](recover-the-tool.md#before-you-start-was-the-lost-server-read)).
- **Ends**: when the check no longer finds it. The log then says `No longer found:`, and the object.

### `restore-refused`

"The way the platform starts or runs the database would make a restore of it refuse." Pitrus can no longer read how
Dokploy starts the database (its image, its start-up command, its arguments), or the database is no longer on
Dokploy's network. The **Overview** shows that database as **Restore refused**, with the reason.

Pitrus checks this with a Dokploy key only: at the end of each procedure run, for every protected database. In manual
mode, it never checks.

- **Meanwhile**: the backups go on. A restore of that database would be refused.
- **Do**: undo the change made in Dokploy. Run the database on an image Pitrus restores (see
  [protect a database](protect.md)), give it back its start-up command and arguments, or put it back on Dokploy's
  network.
- **Ends**: at the next check that finds a restore possible, after the next procedure run with a key.

### `tool-backup-failing`

"The backups of the interface's own data keep failing: it could not be set up again from them." The tool backups have
failed for 15 minutes, or this installation is not certified by the master key. The alert names no database: it is
"On the interface".

- **Meanwhile**: the databases stay protected. But [recovering Pitrus](recover-the-tool.md) would start from an older
  tool backup.
- **Check**: on the **Overview**, **Tool backups** says why: the storage cannot be reached, the storage refused the
  backup (check the rights of the access key), or the installation is not certified (**Certify with the master
  key**). **Back up now** tries again at once.
- **Ends**: when a tool backup succeeds.

### `retention-mismatch`

"The storage does not keep the database's backups for the duration set for it: its rules, or a deletion, need
attention." It concerns only a database with [a kept duration of its own](protect.md#keep-a-database-for-less), 24 hours
after the gap began.

- **Meanwhile**: the backups go on. But what is deleted from the database may stay in its backups longer than Pitrus
  says, or, with rules too short, fewer minutes can be restored.
- **Check**: **Settings**, **Protection of the history** says what is wrong. Rules missing, too long or too short: open
  **Lifecycle rules to set in the bucket**, and set them all again at the provider. Backups older than the rules allow:
  look at their tag `pitrus-place` in the bucket, since a rule by tag never deletes an object without it. A deletion by
  Pitrus that stopped: the same section says why.
- **Ends**: Pitrus reads the rules again within the hour, or at once with **Check now**.

## The heartbeat

Every alert above needs a program that runs: the agent, or the interface. When the whole server stops, the interface
with it, no one sends anything. The heartbeat covers that case.

> [!IMPORTANT]
> Give each agent a heartbeat address. It is the only warning when the server of the interface is down.

The heartbeat address is an https address of a monitoring service, of the Healthchecks kind. The agent calls it after
each state it writes, once a minute. The service warns you when the calls stop, even when the server is down.

1. At the monitoring service, create a check that expects a call every minute, with a grace of a few minutes, so that
   a redeployment of the agent does not warn.
2. In Pitrus, enter its address in **Heartbeat address**: under **Agent options** when you protect the first database of a
   server (see [protect a database](protect.md#3-look-at-the-agent-of-the-server)), or later in **Agents**, in the agent's menu
   **More actions**.
   The address is a secret: Pitrus never shows it again.
3. The agent takes the address at its next procedure, as the screen says, such as the next protection of a database
   of its server.

Each agent has its own address, so that a silent agent is not hidden by another one that still calls.

When the service warns, check the server in Dokploy, or at your host if Dokploy does not answer, then the agent's
service.
