# Security model

Pitrus can read all the data of the databases it protects, and replace it: treat it as the most sensitive service you
run. This page says which keys exist, who holds each, what protects the backups, and what Pitrus does not protect
against. The [architecture](../architecture.md), section 6, gives every rule in full, and the
[architecture decision records](../adr) give their reasons.

## The keys, and who holds them

| Key                       | What it does                                                                                | Who holds it                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Master key**            | Every backup can be read with its private key, and with nothing else.                       | You: the rescue file downloaded at the first visit, kept away from the server. Pitrus keeps it sealed for each administrator (the default), or not at all. Agents hold its public key.             |
| **Chain keys**            | One key pair per backup chain: the chain's backups and log are encrypted to its public key. | The agent creates it, seals its private key to the master key, stores it in the bucket with the chain, and forgets it.                                                                             |
| **Agent signing key**     | The agent signs the index of each chain with it.                                            | The agent. Made in your browser, certified with the master key, sealed for every administrator and to the master key.                                                                              |
| **Account key**           | Each administrator's key, which opens the keys sealed for them.                             | Sealed by a passkey that supports PRF, by your password, or by the password of the backups. None of these secrets reaches the server. At the simple level, your browser also remembers it, closed. |
| **Platform API key**      | Lets Pitrus run procedures on Dokploy: protect, install an agent, restore, discard.         | Sealed for the administrators, or disposable, or none at all in manual mode. The server holds it in memory only, 15 minutes at most, for one session.                                              |
| **Interface signing key** | Signs the tool backups.                                                                     | The interface, certified once by the master key.                                                                                                                                                   |
| **Storage key**           | Writes the backups to the bucket.                                                           | The interface, in its tool data, and the agents. An agent can have a key of its own, limited to its folder (**Agents**, **Storage key**).                                                          |

The master key is opened only in your browser, at the simple level as at the strict one. It never reaches the server, an
agent or a job: the browser creates it, unseals it, certifies the agents with it, and opens only the chain keys a restore
needs.

## The way you sign in

Each administrator chooses how they sign in, and may keep several ways: passkeys, and one password.

| What happens                         | Passkey                       | Password + TOTP                                           | Password alone     |
| ------------------------------------ | ----------------------------- | --------------------------------------------------------- | ------------------ |
| Your password is stolen or guessed   | There is none                 | The code stops it                                         | The account opens  |
| A fake site imitates Pitrus          | It gets nothing               | It signs in, if it uses the code at once                  | It gets everything |
| The server's disk is copied          | No key                        | The password can be guessed on it, then opens the backups | The same           |
| The address of Pitrus changes        | The passkeys no longer answer | Nothing                                                   | Nothing            |
| The server of the interface is taken | The keys, once you come back  | The same, and the password                                | The same           |

- **An account is worth its least protected way in**, and since every administrator can do everything, Pitrus is worth
  its least protected account. **Administrators** shows the protection of each.
- **Your password never leaves your browser.** It opens your keys there, and signs a challenge of the server: neither
  the server, nor a proxy, nor a log sees it. Pitrus cannot reset it.
- **The TOTP protects the sign-in, not the backups**: no code takes part in the encryption. Against a copy of the
  server's disk, the password stands alone. Argon2id slows each guess, and the length of your password does the rest.
- **Wrong passwords are slowed down.** After five failures in a row on a name, the next attempt waits 30 seconds, then
  twice as long at each failure, 15 minutes at most. A passkey and the rescue file still work meanwhile.
- **A passkey that cannot open keys** (without the PRF extension) comes with a password of the backups, which opens
  them and signs nobody in. A copy of the server's disk lets that password be guessed too.

## Simple or strict

You choose how often Pitrus asks for your sign-in, in the **Security** of your account, under **When to ask for your
sign-in again?**, for every administrator. At the **strict** level (**At each restore and each protection**), your keys
close after each gesture, and your sign-in opens them each time. At the **simple** level (**Once, when opening
Pitrus**), signing in opens them, and your browser remembers them for the duration you chose, 30 days at most.

What a thief can do with what they took:

| What the thief has                       | At the strict level                      | At the simple level                                         |
| ---------------------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| A copy of the server's disk              | No key, but a password can be guessed    | The same                                                    |
| Your session's cookie, on their computer | Reads the lists, for hours               | Reads the lists, for the duration you chose. Starts nothing |
| Control of the server of the interface   | The keys, at your next gesture           | The keys, the next time you open a page of Pitrus           |
| Your computer, unlocked, Pitrus open     | Reads the lists; a gesture is refused    | Restores and protects databases, and can copy your keys     |
| Your rescue file                         | Signs in with a code, reads every backup | Signs in with a code, reads every backup                    |

The fourth line is the price of the simple level. A short duration reduces it, and so do locking your screen and
**Lock and sign out**, which forgets the keys at once.

**Your sign-in is asked for at both levels** before what cannot be undone or changes who holds the keys: discarding a
restored database, confirming a switchover, deactivating a database, every setting, every change of a key, of a way in
or of the rescue file, the administrators, and the level itself. The first visit alone saves its steps without asking
again, as long as it fills what was empty.

**What the browser remembers.** It keeps your account key encrypted, with a key that no script can export and with a
half that only the server has. A copy of the browser's files opens nothing without your session; a copy of the server
opens nothing without your browser. Every request that changes something is signed by the browser: a session's cookie
copied elsewhere changes nothing.

Two limits of the simple level:

- A procedure that lasts more than 15 minutes gets the keys again from the browser, so it goes on by itself only while
  one of its pages is open. Otherwise it waits, and goes on when you come back; one that deletes or
  replaces data waits for you to click **Resume**.
- Safari clears what a site keeps after seven days without a visit: you then sign in again. In a private window, or when
  the browser refuses to keep anything, Pitrus asks for your sign-in each time, as at the strict level.

An installation updated from a version where nobody made this choice is strict, and stays so until someone changes it.

## What the agent never holds

- A Dokploy API key: it runs alone, and opens no port. Pitrus gives it its settings through its service's variables
  and a deployment, the only channel.
- A database's main password: it connects with an account limited to replication, which still reads every change.
  Its password is the barrier: the database accepts that account from every network its container is on, and from
  outside when its port is published.
- A private key of the master key: it encrypts with public keys only.

A compromised agent can read its databases live, but not the history of backups: those are encrypted to chain keys it
forgot.

## Encryption and signing

- **Encrypted before it leaves the server.** The agent encrypts the backups and the log with
  [age](https://age-encryption.org), with hybrid post-quantum keys (ML-KEM and X25519): backups live long, and an
  encryption recorded today could be broken later. Pitrus refuses any other key.
- **Signed.** age does not authenticate who encrypted, and the master public key is no secret: anyone who can write to
  the bucket could drop a false chain there. The agent signs the index of each chain, the size and digest of each
  object, with its certified signing key. Pitrus refuses any object the index does not list, or whose size or digest
  differs, and treats a stream as untrusted until it is read to its end.
- **No command from a backup.** A restore never runs a command a backup brings, even from a compromised agent that can
  sign: the settings that run commands are neutralized in the restored database, which takes its start-up settings
  from the platform only.
- **Chain keys during a restore.** Your browser opens the chain keys the restore needs, and hands them to the server,
  which holds them in memory only, 15 minutes at most, and forgets them once the backups are read. They pass through
  Dokploy's own database and the job's variables while the job runs: whoever can read that service in Dokploy then, or
  a backup of Dokploy's database made then, can see them.

## The rescue file and sessions

- **The rescue file gives everything back**: its recovery codes sign you in, each one once, and its master key opens the
  backups and the agents' signing keys again. Whoever finds it can do the same: keep it away from the server and from
  the storage. An invited administrator gets recovery codes alone, which open their account and not the backups. The API
  key of Dokploy is not in the file: you create another.
- **A new rescue file** makes the codes of the old one useless, but the old file still reads the backups, for whoever
  reaches the storage: destroy it.
- **A stolen session does not change the keys.** Every change of the keys or of a secret setting, replacing recovery
  codes, and creating an invitation ask for your sign-in again, even while you are signed in.
- **New account keys are checked.** An account key made or replaced stays to be confirmed until another administrator
  checks its fingerprint with its owner, by voice or in person, before sharing the keys with them.
- **An administrator leaves**: another removes their account (typing their name). What they could open, they may have
  kept: the page then says what to replace. The Dokploy key can be replaced; the master key cannot be revoked, and the
  backups made so far stay readable with it.

## The interface's own data

- The storage secret key and the alert address are kept in clear in the tool data, a file only Pitrus's process reads,
  and are write-only through the interface: never shown again once saved.
- The tool backups are encrypted for the master key and signed by the interface signing key: a forged one is refused
  at a restore.
- Secrets never reach a log or the audit log: keys, passwords, tokens, presigned URLs, webhook addresses.
- Every address the server calls (the Dokploy panel, the storage, the alert channel) is checked when it is saved and at
  each connection: never a loopback, link-local or metadata address, plain `http:` only to private addresses, and no
  redirect followed.
- The server looks for its new versions in the public registry of its image, without an account, and sends nothing about
  your installation. `PITRUS_CHECK_UPDATES=false` keeps it from doing so by itself.
- An update from the interface installs the image that registry names, pinned by its digest: you trust the publisher of
  Pitrus as you did when you installed it. Nothing is installed without the click of an administrator.

## The proxy in front of Pitrus

The audit log records the address each sign-in came from. Pitrus takes it from `X-Forwarded-For` only when the request
comes through Dokploy's proxy, named by `PITRUS_TRUST_PROXY=dokploy-traefik` in the template, and resolved on
Dokploy's network. Any other sender, including a client that sets the header itself, is recorded by its own address.
Keep that setting as the template writes it.

## Your choices that change the protection

- **Who deletes old backups.** With lifecycle rules of the bucket, the keys you give Pitrus need only write: a stolen
  one cannot delete a backup, but it can write over one, and the bucket keeps the earlier version seven days under the
  rules Pitrus gives, longer with object lock. With Pitrus deleting, its key can delete, and every page warns that the
  history is not protected. Turn versioning on in the bucket: without it, a key that can only write erases a backup by
  writing over it. **Protection of the history**, in **Settings**, shows what the storage key can do.
- **How long deleted data stays in the backups.** Longer than the kept duration: Pitrus shows the delay beside it. See
  [after how long deleted data is really gone](protect.md#after-how-long-deleted-data-is-really-gone).
- **The way you sign in**: see [above](#the-way-you-sign-in). Prefer a passkey.
- **How often Pitrus asks for your sign-in**: see [simple or strict](#simple-or-strict).
- **Who keeps the master key.** If Pitrus keeps it sealed, a restore needs no file. If it does not, nothing on
  the server can open the backups, but each restore and each new agent needs the file.
- **The access mode.** Manual mode gives Pitrus no Dokploy key at all, but you apply each step yourself: reread what
  you paste into Dokploy, since a compromised interface could hand you a harmful compose file.
- **Exposure.** Nothing needs the interface to be reachable from the Internet: the agents never connect to it. Put it
  behind an access proxy or a VPN that still serves it over HTTPS on its domain. You can even stop its service in
  Dokploy when you do not use it: backups go on without it, and each agent's heartbeat address takes over its
  monitoring.

## Destructive procedures

Discarding a restored database, switching over and removing an administrator ask you to type a name, then for your
sign-in.
A restore always goes next to the original. Pitrus never deletes backups as a side effect of a change of settings, and
never deletes a bucket or turns its versioning off.

## What Pitrus does not protect against

- **Whoever controls the server of the interface** can change the page it serves, and take the keys the next time an
  administrator opens them: at their next gesture at the strict level, at their next visit at the simple one.
- **A Dokploy key that can create a service is as good as control of the server**: Dokploy deploys a compose file
  without checking its content. Keep Pitrus's member limited, prefer disposable keys or manual mode if that matters to
  you, and know that the dedicated member still sees the name and state of every container of the server.
- **A compromised agent** reads its databases live.
- **Chain keys during a restore** can be read by whoever reads the restore's job in Dokploy at that moment.
- **Your browser**: an extension or malware in it can read what the page opens. At the simple level, it need not wait for
  a gesture.
- **A departed administrator** keeps what they saw: the master key cannot be revoked.
- **A lost master key** with no sealed copy left: no one can read the backups, not even you.
- **The same server for everything**: if the server of the interface is also the server of the databases, losing it
  loses both. The backups and the tool backups stay in the bucket: see [recover Pitrus](recover-the-tool.md).

Found a vulnerability? Report it privately, as [SECURITY.md](../../SECURITY.md) explains.
