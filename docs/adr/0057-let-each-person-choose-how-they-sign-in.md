# 0057. Let each person choose how they sign in, and explain each step of the first visit

- Status: accepted
- Date: 2026-12-26

## Context

Pitrus signs in with a passkey only ([ADR 0004](0004-sign-in-with-passkeys-only.md)). It is the best protection, and for
some people one constraint too many: a passkey they do not find again on their phone, a password manager whose passkeys
cannot open keys, a trial on a server nobody else reaches. The maintainer, who had set the password aside, asked for the
opposite on 2026-12-26: the person chooses, and Pitrus says which choice is best.

The first visit has the same fault. It names a passkey, a passphrase, recovery codes, a master key, an account key and a
platform key before the person has seen what any of them is for, says of none whether it can be skipped, and saves the
platform, the storage, the alerts and the level in one long form. The maintainer approved the drawings of another visit
the same day: five steps, each with what it is for, when it serves and whether it is mandatory, on one plan of the
installation that fills in as the person goes.

What was read before deciding:

- NIST SP 800-63B-4 asks for 15 characters of a password that is the only factor and 8 beside another one, refuses the
  most common passwords, forbids rules of composition, and counts neither passwords nor one-time codes as resistant to
  phishing.
- RFC 6238 (TOTP) recommends steps of 30 seconds, accepts one step of delay, and forbids accepting a code twice.
- The code of 1.1.0 already has what a password needs in the browser: Argon2id over the passphrase, HKDF, and Ed25519
  keys derived from a secret (the certification key,
  [ADR 0009](0009-certify-agents-with-a-key-derived-from-the-master-key.md)).
- The signing keys of the agents are sealed to the administrators' account keys alone
  ([ADR 0027](0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)). Someone who loses their only way
  in and holds the rescue file reads every backup, but can no longer change an agent: the drawings promise more.

## Decision

### Three ways to sign in, chosen by each account

| Way in          | Shown as                  | For                                                  |
| --------------- | ------------------------- | ---------------------------------------------------- |
| Passkey         | very strong, **advised**  | everyone who has a recent device or password manager |
| Password + TOTP | strong                    | whoever does not want a passkey                      |
| Password alone  | weak, said on each screen | a trial, or a Pitrus closed to the Internet          |

- Each administrator chooses for their own account, when it is created and later in the security settings. An account
  may have several ways in: passkeys, and one password at most. The protection shown is that of the weakest one, and the
  screen says so before it adds a weaker one.
- Nothing changes for an existing account: it keeps its passkeys until its owner chooses.
- An account always keeps one way to sign in and one way to open its keys: the rule on the last passkey becomes a rule
  on the last way in.
- No code by email: it would ask for a mail server before the first backup.

### The password opens the backups too, and never leaves the browser

An account has one password, never two. It signs in, and it is the passphrase of
[ADR 0011](0011-seal-the-keys-in-the-browser-with-an-account-key.md): it opens the copy of the account key already
sealed under `passphrase`, in the same format. From the password, normalized in NFKC, one run of Argon2id with the costs
of ADR 0011 gives 32 bytes, from which HKDF-SHA-256 derives, with the same salt:

- the sealing key, as today (info `pitrus account key sealing v1`);
- the seed of an Ed25519 key, the **password key** (info `pitrus password sign-in v1`).

The server keeps the salt, the costs and the verifying key. To sign in, the browser signs a message that carries the use
(sign-in or confirmation), the origin, the installation and a challenge of the server, used once, for five minutes: the
ceremony of a passkey, with a key the person can retype. Neither the password nor anything that signs in a second time
crosses the network or enters the server's memory. The browser refuses costs lower than those of ADR 0011.

**What a password must be.** Twelve characters at least, the floor of the passphrase, and no rule of composition. The
browser, which alone sees it, refuses a password of a list of the most common ones shipped with the interface, and one
made only of the account's name, of `pitrus` or of the address. Pitrus cannot reset it; the rescue file can.

**The name identifies the account** when a password is used. It is compared in NFKC, trimmed, in lower case, and is
unique among the accounts that have a password, so that the names already in the tool data need no change. For a name it
does not know, or whose account has no password, the server answers the costs in force and a salt derived from the name
with a secret of the installation, then refuses the signature in the same words and after the same work.

**Attempts are counted per name too**, beside the limit per address: after five failures in a row, the next attempt
waits 30 seconds, then twice as long at each failure, 15 minutes at most. The count covers the password, its code and
the confirmations, for unknown names as for the others, and only a complete sign-in clears it. Recovery codes are not
held back by it.

**A passkey that cannot open keys** (no PRF output) keeps its passphrase, which the screens call the password of the
backups. It opens the keys and does not sign in, unless its owner makes it a way in.

### The TOTP code

- RFC 6238 with the settings every application reads: SHA-1, six digits, 30 seconds, a secret of 160 bits. The server
  accepts the current step and the one on each side, and refuses any step up to the last it accepted.
- The secret is made by the server and shown once, as a QR code drawn in the browser and as text. It is kept only once a
  code proved that the application holds it. A new account comes with its password, its code and its account key in one
  request: none exists with half of its protection.
- The server keeps the secret readable in the tool data, as it keeps the storage's
  ([ADR 0012](0012-keep-the-storage-and-alert-secrets-write-only-in-the-tool-data.md)): it checks the codes alone. No
  route gives it back.
- The code is asked after the password, once the signature is right. The sealed forms leave the server after both.

### What a password confirms

Wherever a fresh assertion of a passkey is asked today, an account with a password may answer with its password, and
with its code when it has one: the confirmation of ADR 0011, the unlocks of the strict level, and everything the simple
level of [ADR 0054](0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md) leaves to the passkey. The token is the
same: one change, five minutes, this session. Turning the TOTP off, or replacing it, asks for the current code. At the
simple level, the sign-in with a password opens the keys as a passkey does, and the browser remembers them in the same
vault.

### The first visit, in five steps

1. **Your account** (mandatory): the name, the way in, and the TOTP or the password of the backups when the choice asks
   for it.
2. **The storage** (mandatory). The server writes a small object at a fixed name of the installation's folder and reads
   it back before it saves. It does so again when the place or the key of the storage changes, never in the daily check
   of [ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md), which still writes nothing.
3. **The platform** (mandatory), with a kept key (advised), a key for one use, or by hand. A key given is tried before
   it is saved.
4. **The rescue file** (mandatory). The recovery codes and the master key are made here, in one file. The person ticks
   that they keep it off the server, and the interface certifies its signing key with it
   ([ADR 0032](0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)).
5. **The alerts** (optional, said as such).

Each step shows the plan of the installation, with the part it adds, and says what it is for, when it serves, and what
happens without it. The words "account key", "master key", "passphrase" and "recovery codes" leave the main path, where
two notions remain: your sign-in, and the rescue file. The settings and the guides keep the exact words of the glossary.

**Each step is saved when it ends**, and an interrupted visit goes on from the first mandatory step that is missing.
`POST /api/settings/first` goes away. So that five steps do not ask for five passkeys, **the signature of the browser
confirms what fills an empty place**, at the simple level: the first storage, the first access to the platform, the
first alert channel, the master key when there is none, and the recovery codes of an account that never had any.
Replacing any of them wants a confirmation, as before. The server checks that the place is empty in the transaction that
fills it.

**A new installation starts at the simple level**, until the sign-out, which the first visit already proposed. How often
Pitrus asks for the sign-in is no longer a question of the first visit: it moves to the security settings. An
installation updated without that setting stays strict (ADR 0054). Keeping the master key sealed, which the first visit
also asked, stays the default
([ADR 0050](0050-hold-no-permanent-platform-key-and-leave-the-security-choices-to-the-person.md)) and is changed in the
settings.

An invited administrator chooses their way in the same way, then downloads their recovery codes. Their file holds no
master key: another administrator shares it, once the fingerprint of their account key is checked (ADR 0011).

### The rescue file gives everything back

- **The signing key of each agent is also sealed to the master key**, once, when the agent is installed, with the label
  of ADR 0027. An agent installed before gets its copy the next time the browser of an administrator who holds that key
  opens the keys. The server never overwrites a copy, and the security settings name the agents that still lack one.
- **Losing every way in.** The person gives the file to the page, in the browser. The page sends its recovery codes, of
  which the server uses up the first still valid: that signs in, as today. Within the 15 minutes that follow, the person
  sets a new way in (a passkey, a password, a TOTP) without a confirmation. If the account key no longer opens, the
  master key of the file, which stays in the browser, opens the agents' copies. The browser then makes a new account
  key, seals everything to it, and proves that it holds the master key, as ADR 0011 asks before a kept copy changes.
  That proof also confirms the new account key. The screen then offers to remove the ways in that are lost.
- **The platform key does not come back**: it is not in the file, nor sealed to the master key. The person creates
  another on the platform, or another administrator shares it.
- **A new rescue file** makes the old codes useless. It holds the same master key: the screen says that the old file
  still reads the backups, for whoever reaches the storage.

### In the tool data

A table of passwords (account, compared name, salt, costs, verifying key), one of TOTP secrets (account, secret, last
step accepted), the copy of each agent's signing key for the master key, the secret behind the salts of unknown names,
and new values for the way a session was opened and for the kinds of ceremony. The audit log says how each person signed
in, and records a password set, changed or removed, a TOTP turned on or off, and an account recovered with the file. A
sign-in with a password triggers no tool backup, like one with a passkey.

## Consequences

- What each choice stops, which the interface shows in these terms:

  | What happens                      | Passkey                                                  | Password + TOTP                                            | Password alone     |
  | --------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------- | ------------------ |
  | The password is stolen or guessed | There is none                                            | The code stops it                                          | The account opens  |
  | A false site imitates Pitrus      | It gets nothing                                          | It signs in, if it uses the code at once                   | It gets everything |
  | The server's disk is copied       | No key (1)                                               | The password can be guessed offline, and opens the backups | The same           |
  | The server's address changes      | The passkeys are lost                                    | Nothing                                                    | Nothing            |
  | The interface's server is taken   | The keys, at the next visit (simple) or gesture (strict) | The same, and the password                                 | The same           |

  (1) Unless the account also has a password, or its passkey needs a passphrase.

- **The TOTP protects the sign-in, not the backups.** No code takes part in the encryption: against a copy of the disk,
  the password stands alone. Argon2id slows each guess; the length of the password does the rest.
- **Every administrator can do everything, so the installation is worth its weakest account.** The list of
  administrators shows the protection of each. A minimum imposed on all is left for a need.
- Twelve characters are below the fifteen NIST asks of a password used alone. Pitrus keeps the floor of its passphrase
  and shows this choice as weak; raising it later touches only the passwords set afterwards.
- Someone who knows a name can hold back the sign-in with a password of that account, 15 minutes at a time. A passkey
  and the rescue file still open. The counters live in memory: a restart clears them.
- A name whose salt changes one day is the name of an account that changed its password: whoever asks for the same name
  for months can learn that it exists, and nothing else.
- Several confirmations in a row with a TOTP wait for the next code, 30 seconds at most, since none serves twice.
- Whoever finds the rescue file can now open the signing keys of the agents. They could already sign in, read the
  backups and certify an agent of their own, whose chains would verify: what they gain is the password of the
  replication user of each database, which serves only inside the platform's network.
- An agent whose key was never opened since the update is not covered by the file; it keeps running, and a new agent
  takes over as ADR 0027 says.
- The object that tries the storage stays there, a few bytes at one name; with object lock, as long as the lock says.
- A way in that a proxy or an extension of the browser reads is lost, whatever it is: HTTPS stays mandatory, and the
  advice not to expose the interface stays.
- A rollback to an earlier version restores the copy taken before the upgrade (ADR 0032): an account created since with
  a password is not in it.

## Alternatives considered

- **Passkeys only, better explained.** The visit would be clearer, and the choice still missing, which is what was
  asked.
- **A code by email.** A mail server to set before anything else, and an account worth what the mailbox is worth.
- **Send the password, and hash it on the server.** The usual way. The server, its logs and every proxy that ends TLS
  would see what opens the backups.
- **Send a value derived from the password, and keep its hash.** Simpler by little: whoever sees it once signs in as
  long as the password lives. A signature serves once, and the code to make and check one is already there.
- **OPAQUE.** It hides the salt from strangers and resists an observer inside TLS. The server that holds the sealed copy
  can guess offline all the same, and it adds a protocol, with WebAssembly that the content security policy refuses.
- **Two passwords, one to sign in and one for the backups.** Two things to remember and to confuse, which the first
  visit suffers from today.
- **Encrypt the TOTP secret under the password.** It protects from whoever has the disk and not the password, who cannot
  sign in anyway.
- **Ask for the code before a deletion only.** Fewer codes, but the password alone would then redirect the platform's
  address or the storage, and remove the code itself.
- **Leave the strength unsaid, or forbid the password alone.** Unsaid, the choice is blind; forbidden, a trial on a
  laptop asks for a phone.
- **Lock an account after some failures.** Whoever knows the name would close the account for good.
- **Seal the platform key to the master key as well.** The rescue file would then hold the whole server; a platform key
  is made again in a minute.
- **Derive the signing keys of the agents from the master key.** ADR 0027 set it aside: each activation would open the
  master key. A copy that serves only to recover does not.
- **Keep one request for all the first settings.** An error in the fourth field loses the first three, and a visit cut
  short starts again.

## Amendments

**2026-12-26, with the rescue copies of the agents.** The server cannot open a rescue copy, so a false one would be seen
only on the day it serves: a session alone could have left one for each agent without a copy, never to be replaced. The
agent's signing key therefore signs its own copy (a versioned message with the installation, the agent and the sealed
form), and the server checks the signature with the agent's verifying key. The browser holds that key in both cases,
when it installs an agent and when it opens the keys, so nothing more is asked of the person. Before it seals, the
browser also checks the master public key the server gives against the master key kept for this administrator, when
there is one.

**2026-12-26, with the password.** The list of the most common passwords holds the pieces they are made of, not whole
passwords. Few leaked passwords have twelve characters or more, and those are nearly all built the same way: common
words, a run of the keyboard or of the alphabet, a character repeated, a year or a few digits, letters written as digits.
The browser refuses a password made of such pieces only, and one made of them with the account's name, `pitrus` or the
address. The list ships in the code, in the languages of the interface, and refuses `Password2026!` as well as the
variants no list would hold.

**2026-12-26, with the first visit.** What building the five steps settled:

- The platform's key goes to the server once with its sealed copies, over the same request, to be tried on the platform
  before anything is kept. The server drops it with the request. It already sees this key at each procedure, for 15
  minutes at most, and a key that does not work is said on the step where it was typed rather than at the first
  protection.
- The recovery codes are made at the rescue file's step, not with the account. A page closed after the download makes
  another file: its codes replace the former ones, behind a confirmation since the place is no longer empty, and the page
  says to throw the former file away. The master key is recorded only once the person has said the file is kept, so a
  file lost on the way never leaves an installation sealed to a key nobody has.
- Filling an empty place takes the signature of the browser at the simple level, and the server checks at the moment it
  writes that the place is still empty: two pages open at once cannot replace each other's setting.
- A passkey that cannot decrypt leaves two ways: the password of the backups, or another passkey, made elsewhere, that
  can.
- The address of the platform starts filled in with its address inside its own network, which is right for whoever
  installed Pitrus from the catalog.
- The public status names the platform, for the pages shown before any account. It is what the interface is made for, not
  something of this installation.
- The storage is tried with an object at a name of its own, `.pitrus-storage-trial`, that the monitoring knows and does not
  report. The key may only write, so the object stays.
- The QR code of the TOTP is drawn in the browser by the interface's own encoder, a few hundred lines tested against codes
  that a phone's decoder read back, rather than by a dependency that would hold the secret.

**2026-12-26, with the sign-in, the settings and the lost access.** What building them settled:

- With the rescue file, the account always gets a new account key, even when a password still known would open the former
  one: the person has just said that they lost their way in, and one rule is easier to trust than two. The password and
  the TOTP of the former key go with it. A former passkey still signs in and opens nothing, until its owner removes it,
  which the last page offers. The platform's key is therefore always to be given again.
- With a code alone, the new account key is not confirmed, and the backups stay closed: another administrator shares them,
  or the file, once found, opens them from the security page. An account whose password of the backups is still known
  only adds a passkey, and keeps its key.
- An administrator alone who comes back with a code alone leaves no account that opens the master key, so Pitrus no longer
  keeps it. The file given later may have it kept again, which the page proposes, ticked in advance for whoever is alone:
  no team then chose otherwise.
- The rescue copies are given to any session of the account, without a confirmation: only the master key opens them. What
  they open goes back to the server sealed, with the proof that this browser holds the master key.
- A passkey added by someone signed in is sent with its sealed copy of the account key, in one request and under one
  confirmation. It no longer signs in for a while without opening the backups.
- The way in that replaces another one answers alone the confirmation that removes it. A new password or passkey that does
  not work is seen while the former one still opens. The choice between keeping and replacing is asked only of an account
  with one way in: with more, each one is removed from the list.
- Each passkey keeps the kind of device it was made on, read from the browser and from nothing else, so that the lost one
  can be told from the others. A passkey made before has none.
- A TOTP code given twice has its own message: the person waits for the next one, instead of looking for a mistake.
- How often Pitrus asks for the sign-in is on the security page, with the ways in and the rescue file.
