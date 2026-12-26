# 0054. Open the keys at the sign-in, or at each gesture, as the person chooses

- Status: accepted
- Date: 2026-12-24

## Context

Pitrus exists to restore a database to the minute in a few clicks. The first installation outside the test servers
showed that it did not: the restore worked, and asked for the passkey again and again on the way. Counted in the code and
the tests of 1.0.0, the first visit and its settings took 13 clicks and 7 passkeys, protecting a first database 11 clicks
and 3 passkeys, and a restore 5 clicks and one passkey, once more after 15 minutes. On a device whose passkeys have no
PRF, a passphrase came with each unlock.

Two rules of [ADR 0011](0011-seal-the-keys-in-the-browser-with-an-account-key.md) cause it: the browser keeps no opened
key once a gesture ends, and each change wants a passkey of its own. They protect against real attacks, a stolen cookie
first of all. They are worth their price for some people, and too much for one person who restores a database of their
own server.

What was tried first, in Chromium with its virtual authenticator:

- a passkey gives its PRF output at the sign-in itself, with no credential named, so that one gesture can sign in and
  open the keys;
- IndexedDB keeps a Web Crypto key that no script can export, across a reload;
- a secret closed with that key and with a half held by the server does not open without the half.

## Decision

**Two levels, chosen by the person.** At the **strict** level, everything stays as ADR 0011 says. At the **simple**
level, the sign-in opens the keys, and the browser remembers them for the duration chosen: one hour, eight hours, one
day, or until the person signs out, thirty days at most. The setting is `key_opening` in the tool data. An installation
without it is strict: an update of Pitrus changes nothing until someone chooses. The first visit proposes the simple
level, until the sign-out. Changing the level or the duration always wants a passkey.

**Two rules of ADR 0011 no longer hold at the simple level**, and only there:

- "no secret is kept in IndexedDB": the browser keeps the account key there, closed as said below;
- "a session alone changes nothing": the browser's signature stands for the passkey, for the gestures listed below.

**What does not move, at either level:**

- the master key never leaves the browser, and never reaches the server
  ([ADR 0007](0007-open-the-master-key-in-the-browser.md));
- the server keeps no platform key that opens by itself, and holds one in memory for fifteen minutes at most
  ([ADR 0050](0050-hold-no-permanent-platform-key-and-leave-the-security-choices-to-the-person.md)). A procedure that
  outlives it receives it again from the browser, without a gesture.

**The browser vault.** The browser makes two keys no script can export, and keeps them in IndexedDB: a device key
(HMAC-SHA-256) and a signing key (ECDSA, P-256). The account private key is encrypted next to them with AES-256-GCM. Its
key is derived by HKDF-SHA-256 (info `pitrus browser vault v1`) from the HMAC of the server's half by the device key. The
installation, the account and the use are its additional data. The server's half is 32 random bytes, made with the
session and kept in its row. So the vault opens only in that browser, and only while that session lives: a copy of the
browser's files, or of the server's disk, opens nothing alone. The opened account key lives in the object of a gesture,
as before. When IndexedDB is refused (a private window), the browser gives no key and the session behaves as strict.

**A session bound to a browser.** The browser gives its public signing key with a passkey's answer: at the sign-in, at an
unlock, when it accepts an invitation, or when it saves the level. The server then opens a new session, bound to that key.
The session lasts the duration in force when it starts, whatever its activity. A shorter duration applies at once to the
sessions open; a longer one counts from the next sign-in, so that no session already over opens again. Without a browser's
key, a session keeps the two hours of idleness and twelve hours of ADR 0004. Going back to strict closes every session
bound to a browser, and deletes their halves. What is deleted is overwritten in the tool data (`secure_delete`) and leaves
its write-ahead log at once: a later copy of the disk lacks the half of a session that ended.

**The browser signs each request that writes.** In a bound session, such a request carries
`pitrus-browser-proof: <challenge>.<signature>`. The challenge comes from the server, serves once, for a minute, in that
session. The signature covers it, the method, the path and the SHA-256 of the body. The guard that resolves the session
checks it, on every route but those marked `@WithoutBrowserProof(reason)`: the ceremonies a passkey answers, the
challenge itself, and the sign-out. A cookie copied to another computer therefore changes nothing and opens no key.

**What the signature confirms in place of the passkey** (`@Confirmed({ byBrowser: true })`): planning a restore,
installing an agent, matching it with its server, protecting a database, and planning a copy back or a repoint. They
delete nothing, and change neither a key nor who administers. Everything else wants the passkey at both levels:
discarding, the typed confirmation of a switchover, deactivating, showing a secret, every change of a key, a passkey, a
passphrase, the recovery codes or the administrators, and every setting. A test holds the list closed, and calls every
other route with a signature alone.

**A procedure stopped for want of a key goes on by itself** while one of its pages is open: the browser hands the key over
again. One that deletes or replaces data (discarding, deactivating, copying back, repointing) goes on only from the page
where the person ran it: opening its page to look at it must not start it again.

**Fewer passkeys on the first visit, at both levels.** The passkey just made for an account confirms the creation of its
account key: the server gives a confirmation with the new session. The settings of the first visit (access to the
platform and its sealed key, storage, alert channel, level) are saved by one request under one passkey, all or none
(`POST /api/settings/first`), and only once. The recovery codes and the master key are downloaded in one file, which age
reads as it is, the codes being comments.

**A new address of the panel may keep its key.** ADR 0011 deletes the sealed platform key when the address changes. The
screen now says so before saving, and offers to keep the key: the browser opens it and seals it again, in the very
request that changes the address, under the same passkey. Without that answer, the key is deleted as before.

## Consequences

- A restore takes three clicks and a minute, with no passkey, for a person signed in at the simple level.
- The simple level protects less, and the interface and the guide say it in plain words:

  | What the thief has                       | Strict                                | Simple                                                  |
  | ---------------------------------------- | ------------------------------------- | ------------------------------------------------------- |
  | A copy of the server's disk              | No key                                | No key                                                  |
  | The session's cookie, elsewhere          | Reads the lists, for hours (1)        | Reads the lists, for as long as the duration            |
  | Control of the server of the interface   | The keys at the next gesture          | The keys at the next visit of a page                    |
  | The computer, unlocked, Pitrus signed in | Reads the lists; a gesture is refused | Restores, protects, and reads the keys as the page does |

  (1) And, for 15 minutes after a gesture, can carry on a procedure already prepared: no browser signs at that level.

  The last row is the price of the simple level. A short duration and the sign-out reduce it.

- A script injected in the page, or an extension that reads it, takes the account key at the simple level without waiting
  for a gesture. The content security policy stays what stands in its way.
- Each request that writes costs one more request, for its challenge, in a bound session.
- A browser that clears its storage and keeps the cookie (Safari does it after seven days without a visit) can no longer
  sign: the interface signs out, and the person signs in again.
- The sign-in options say whether the level is simple, to who has not signed in: they carry the `prf` extension.
- A session of the simple level is a row that lives as long as the duration, with its half. A tool backup carries it,
  encrypted, and a restore of the tool closes every session, as before.

## Alternatives considered

- **Keep the opened keys in memory only.** Each reload and each new tab would ask for the passkey again.
- **Keep the account key in the browser without the server's half.** A sign-out, or a level made strict elsewhere, would
  close nothing: the vault would still open.
- **Let the server keep the platform key, or the master key, opened.** One copy of the server's disk would then give the
  platform, or every backup.
- **Trust the session's cookie alone at the simple level.** The attack ADR 0011 was written for, as it was.
- **Make the simple level the default of every installation.** An update would lower the protection of people who chose
  nothing.
- **A single level, simpler than today's strict.** People who hold the databases of others need the strict one.

## Amendment of 2026-12-26: a password opens the keys too, and the first visit saves each step

[ADR 0057](0057-let-each-person-choose-how-they-sign-in.md) changes this record in four places:

- wherever it says a passkey, an account with a password may answer with it, and with its TOTP code when it has one, at
  both levels;
- a new installation starts at the simple level, until the sign-out, and the level moves from the first visit to the
  security settings. An installation updated without the setting stays strict;
- `POST /api/settings/first` goes away: each step of the first visit is saved when it ends;
- the browser's signature also confirms what fills an empty place: the first storage, the first access to the platform,
  the first alert channel, the master key when there is none, and the first recovery codes of an account. Replacing any
  of them still wants a passkey or a password. The test that holds the list of routes closed holds these too.
