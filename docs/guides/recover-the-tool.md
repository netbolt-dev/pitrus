# Recover Pitrus from its tool backups

When the server of the interface is lost, the backups of the databases stay in the bucket, and so do the tool backups:
copies of the interface's own data, made every day, after each change and before each upgrade
([ADR 0032](../adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)). A new installation gets all of
it back with two things only: the rescue file and the bucket.

What a tool backup holds: the accounts, their passkeys, passwords (never in clear) and recovery codes, the account keys
and their sealed copies, the master key, the platform key and the agents' signing keys sealed to the administrators, the
settings (storage, alert channel, platform access), the registry of agents and protected databases with each agent's
heartbeat address, the procedures and where each stands, what the monitoring keeps between two rounds, and the audit
log.

This page covers three cases: a server lost but not read by anyone (a disk that failed, a server deleted), a server
that someone else may have read (a compromise), and the rollback of an upgrade. If the server runs and you alone are
locked out, start with the next section: nothing has to be restored.

## You cannot sign in any more

On the sign-in page, click **I cannot sign in**. It says what each loss asks for:

| You lost                         | You need                                                              |
| -------------------------------- | --------------------------------------------------------------------- |
| Your phone or your computer      | Another device that has your passkey, or the rescue file              |
| Your password                    | The rescue file                                                       |
| The rescue file                  | Your usual sign-in: create a new file in **Security**                 |
| Your sign-in and the rescue file | Another administrator, who removes your account and invites you again |

With the rescue file:

1. Click **Use my rescue file**, and give the file. It is read in your browser: its codes alone go to Pitrus, never its
   key. The first code still valid signs you in, and is used up.
2. **Choose your new sign-in**, within 15 minutes: a passkey, or a password. Pitrus asks for nothing more meanwhile.
   The key of the file opens your backups again with it, and gives back the agents' signing keys.
3. **You are back in** lists what is left: remove the way in you lost, since a passkey still opens Pitrus for whoever
   unlocks the device; create the API key of Dokploy again, which is not in the file; and make a new rescue file if
   someone may have seen this one.

The backups never stopped meanwhile. If you only have codes, or a printed file, click **I only have my codes, or a
printed file**: they sign you in, and another administrator, or the key of the file, opens the backups again.

## Before you start: was the lost server read?

If anyone else may have read the disk of the lost server, they may hold what its tool data keeps in clear: the
storage access key, the address of the alert channel, and the key the interface signs its backups with. Then, before
the restore:

1. **Create a new storage access key** at the provider, for the same bucket and prefix, and **delete the old one**.
   The old key can write and delete in the bucket: as long as it works, whoever holds it can erase what the restore
   writes there, the retirement of the lost interface among it (see step 5).
2. **Create a new address for the alert channel** (a new webhook of the chat, or a new address for the JSON alerts),
   and delete the old one: whoever holds it can post false alerts, or read what the alerts say if it is theirs.

The restore brings back the settings of the backup, the old key and the old address with them: you enter the new ones
once signed in (see "After the restore").

## Never restore against the bucket of a server still running

> [!CAUTION]
> A restore retires the server whose backup it restores, even one still running: that server's tool backups stop
> until its new key is certified with the master key. Stop that server first, or restore from a copy of the tool
> backups.

A restore retires the interface that made the backup it restores, whether that server is lost or not: the bucket
cannot tell. Restoring a backup of a server still in service, to rehearse this procedure against the real bucket, or
to move Pitrus without stopping the old server first, retires that server. Its next backup finds the retirement: it
makes itself a new interface key and its backups stop, as when its key was never certified, and alert after fifteen
minutes. Its overview then offers to certify the new key with the master key, which starts its backups again.

- To rehearse, copy the tool backups to another prefix, or another bucket, and restore from the copy.
- To move Pitrus, stop the old server in Dokploy before the restore, and do not start it again.

## What you need

- **The rescue file**, `pitrus-rescue-<address>-<fingerprint>.txt`, downloaded at the first visit: it holds the master
  key. An installation made by an earlier version gave a master key file, `pitrus-master-key-<address>-<fingerprint>.txt`,
  which serves the same way. A master key that Pitrus kept sealed is in the tool data that was lost: its copies come
  back only once the restore is done, so the file itself is needed to start.
- **The storage of the backups**: the endpoint, region, bucket and installation prefix, and an access key that can
  read and list that prefix, and write in it. After a compromise, the new key; otherwise the key of the lost
  installation, if it is still valid.
- **Pitrus of the same version as the lost one, or a later one.** A tool backup made by a later version is refused,
  and the screen says so; a later version migrates an older backup.
- **The same address for the interface, if you can**: the same `PITRUS_ORIGIN` (the address the browser opens) and the
  same `PITRUS_RP_ID` (the domain the passkeys are bound to). On the same address, everyone signs in as before; on
  another one, passwords still work, and every passkey has to be registered again (see below).

## The steps

1. **Install Pitrus** from its template, as [the installation](install.md) does (steps 1 and 2), on a new server or
   in a new project: its data on a new, empty volume (`PITRUS_DATABASE` names the file of the tool data, in the volume
   the template mounts), the same `PITRUS_ORIGIN` and `PITRUS_RP_ID` as the lost one if you can, and the new setup
   token the template generates (`PITRUS_SETUP_TOKEN`). The
   [environment variables](install.md#environment-variables-of-the-service) describe each. Do not create the first
   account.
2. **Open it.** On an installation without an account, the first page of the visit also offers to bring back a Pitrus
   you had: click **I already had Pitrus, I want it back**.
3. **Enter the setup token, the storage and the master key.** The page derives the certification key from the master
   key and sends only that public key to the server, which lists the tool backups the master key certified. The master
   key never leaves the page.
4. **Choose the backup.** The most recent are offered, newest first, with the time they were made, in the time of your
   device, and the interface that made them: after a first restore, the bucket holds the backups of several. A backup made by a later version of Pitrus is marked, and the newest one this version can read is chosen first; older backups are under **An older backup**. Choose the newest, unless you need the state of an earlier day; after a
   compromise, choose the newest made before the server could have been read. If the page says that
   objects were refused, some objects of the bucket did not verify: they are never offered.
5. **Restore.** The page opens the key of that backup with the master key, certifies the new interface key, and signs
   the retirement of the interface that made the backup, at the time of that backup. The server checks all three,
   downloads the backup, checks its size and digest, decrypts it, refuses one of another installation or one it cannot
   read whole, brings an older one to its own version, and stores the retirement in the bucket; then it replaces its
   tool data in one go, keeping its own audit log after the backup's. Nothing changes if any of it fails. From then
   on, no backup that the old interface makes after that time is offered to a restore: the key of the lost server
   may be in other hands. If that server is still running, it notices at its next backup and waits for its new key to
   be certified (see above).
6. **Sign in again.** Every session was closed.

## After the restore

- **After a compromise, enter the new secrets** at once, in the settings: the new storage access key, and the new
  address of the alert channel. The settings came back with the old ones, which no longer work, or no longer should.
- **After a compromise, change the passwords**, and set each TOTP up again, in **Security**: the lost disk holds what
  lets a password be guessed, and the key of each TOTP. Passkeys need nothing.
- **Settings.** The storage, the alert channel and the platform access come from the backup, not from what you typed
  to find it. If the new server reaches the storage at another address, change it in the settings.
- **Tool backups.** They go on at once, under a new interface key, next to the backups of the lost installation, which
  stay readable up to the backup restored. The overview shows when the next one is due.
- **Agents and databases.** The registry comes back with the backup: the overview shows the agents and the protected
  databases again, and after its first check of the bucket, the restore window of each database, which the bucket
  keeps whatever happened to the servers.
- **Procedures.** A procedure that was running, cleaning up or waiting for you in the backup is shown interrupted, as
  after a restart of the server: no run of the new server goes on with it. Its page offers to resume it, with the
  platform key and the agent's signing key handed over again, or to clean it up; one that was being cleaned up can
  only be cleaned up. Each step first checks what is already done on the platform, so a procedure that went further
  after the backup resumes from what it finds. Until it is finished or cleaned up, no other procedure is planned on
  its agent.

## When the tool was on the same server as the databases

The [architecture](../architecture.md) (section 7) warns of this case: if the server of the interface was also the
server of the databases, the databases and their agents went with it. After the restore:

- the overview shows their agents silent, and alerts on it, since no agent writes any more;
- the restore windows of their databases stay readable from the bucket: their backups are there, up to the last
  segment the agents sent.

Getting those databases back on another server is a restore of the databases themselves, not of the tool, and this
procedure does not cover it. The interface restores a database next to its original, on the server of the original
([restore a database](restore.md)): with that server gone, there is no original to restore next to. The backups of a
lost database stay whole in the bucket, readable with the master key.

## Rolling back an upgrade

Before an upgrade changes the tool data, the new version keeps it as it was and stores it as a tool backup of the
earlier schema, before any other. To go back to the previous version:

1. **Stop Pitrus**, in Dokploy, and set its image back to the previous version, in the compose file of its service: the
   same file an [update from the interface](install.md#update-pitrus) changes.
2. **Give it an empty tool data**: a restore runs on an installation without an account only. In the settings of the
   service in Dokploy, mount a new, empty volume where `PITRUS_DATABASE` points, and keep the old volume until the
   rollback is done.
3. **Start the previous version**, and restore, as above, the backup made just before the upgrade: the newest made
   by the previous version, which the screen does not mark as made by a later version. Without a compromise, there is
   no secret to change.

What was done between the upgrade and the rollback is not in that backup, as after any restore.

The agents are not touched, and the previous version of Pitrus never offers to take one back. One
[updated](install.md#update-the-agents) meanwhile keeps running its new version, until the next procedure that changes its
databases: the backup names its former image, which that procedure deploys again.

> [!WARNING]
> Versions up to 1.1.0 know passkeys alone. After a rollback to one of them, the accounts and passwords created since
> the upgrade are gone, the backup being older than they are: each administrator signs in with the passkey they had
> before it. Before you upgrade from such a version, keep that passkey until you know you will not go back.

## What does not come back as it was

- **Sessions**: all closed. Everyone signs in again.
- **Passkeys, on another address.** A passkey answers only on the domain it was registered for (`PITRUS_RP_ID`). If
  the interface now answers at another one, each administrator:
  1. signs in with their password if they have one, or gets back in with the rescue file or their recovery codes, as
     [above](#you-cannot-sign-in-any-more);
  2. registers a new passkey, and removes the former one;
  3. with recovery codes alone, has the backups opened again by another administrator, or gives the rescue file.
- **What changed after the backup.** A backup follows each change by about a minute, so little is lost, but whatever
  was done after the backup chosen is not there: a password changed since opens nothing (the one before does), an
  administrator invited since has to be invited again, and a recovery code used since works once more.
- **Agents installed and databases protected after the backup.** The registry does not know them, and the signing
  key of such an agent, sealed after the backup, is gone: no administrator can redeploy it. It keeps running and
  writing its chains, which stay in the bucket, but the interface neither shows it nor acts on it. Remove its service
  in Dokploy yourself (Pitrus never removes what its registry does not know), then protect its databases again from
  the interface, which installs a new agent on that server.
- **A procedure that finished after the backup** comes back as it stood in the backup: interrupted, or not yet run.
  Resume it: each step finds its work done and goes on to the next.
- **What lived in memory only**: the platform API key and the signing keys handed over for a procedure, the step of
  manual mode waiting for you, and the confirmations of your sign-in. Hand the keys over again to resume a procedure.

## Reading a tool backup by hand

Every tool backup can be opened without Pitrus, with [age](https://age-encryption.org) 1.3 or later and the rescue
file, which age reads as it is, for inspection:

```sh
age --decrypt -i pitrus-rescue-<address>-<fingerprint>.txt -o backup-key.txt interface/<interface>/<backup>/key
age --decrypt -i backup-key.txt -o pitrus.sqlite interface/<interface>/<backup>/data
```

The result is the SQLite file of the tool data, which any SQLite reads. It holds the storage secret key and the alert
address in clear: keep it where the tool data itself would be kept, and delete it after. This way checks no
signature: only the restore of Pitrus checks that the backup was made by an interface the master key certified, and
not retired before it.

## Tested

`pnpm --filter @pitrus/server test:integration` runs the whole recovery against Garage in Docker: an
installation backs up its tool data, an agent's chain is written in the bucket, the installation's folder is deleted,
and a new installation in an empty folder restores it with the master key and the bucket alone, retires the old
interface, signs in with the same passkey, opens the same keys, finds the restore window of the chain again, and backs
up again.
