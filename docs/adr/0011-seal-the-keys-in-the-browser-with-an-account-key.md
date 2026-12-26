# 0011. Seal the keys in the browser with an account key per administrator

- Status: accepted
- Date: 2026-12-19

## Context

Step S15 of the v1 plan. Two secrets of an installation are kept sealed by Pitrus (specification, section 6): the
master private key, by default, and the platform API key of a dedicated member, in the sealed-key access mode. ADR
0007 decided that the master key is created, unsealed and used in the browser only, and that what opens it, the PRF
output of a passkey or a passphrase, never reaches the server.

The forces:

- **Several administrators.** Every account is an administrator (ADR 0004), and each must be able to unlock the keys
  with their own passkey or passphrase. An administrator has several passkeys (a laptop, a phone, a security key),
  adds and removes some, and may change a passphrase.
- **Sharing without the other's presence.** When Ada invites Grace, Ada should be able to give Grace the keys
  without Grace being next to her, and Grace should not need Ada later.
- **PRF is not everywhere.** The PRF extension (W3C WebAuthn Level 3, "Pseudo-random function extension") is
  evaluated by the authenticator with a secret of its own for each credential. Some authenticators, browsers and
  password managers do not support it; then a passphrase takes over (section 9.1). Chromium's virtual authenticator
  supports it (`hasPrf`), which lets the end-to-end tests cover both paths.
- **Post-quantum resistance.** The master key is hybrid (ML-KEM-768 and X25519) because backups live long. Sealing it
  with X25519 alone would bring that resistance back down to that of X25519.
- **A stolen session.** A session cookie must not be enough to destroy the sealed master key, to read a secret, or to
  obtain it later. The security review of S15 showed how a session alone reached the master key: it registered a
  passkey of the thief, or replaced the account key with the thief's, then waited for another administrator to share
  the keys with that key. It also could make an account key impossible to open, by overwriting its copies.

## Decision

**An account key per administrator.** Each administrator has an account key: a hybrid age key pair
(`mlkem768x25519`), created in the browser when the account protects its keys for the first time. Its public key is
stored on the server in clear. Its private key is stored only as sealed copies, one per unlock method: one per passkey
that has PRF, and at most one passphrase. The secrets of the installation are sealed to account keys: the master
private key and the platform API key are each an age file encrypted to one administrator's account public key, one
per administrator who holds it. So:

- adding a passkey, removing one, or changing the passphrase reseals the account key only, never the secrets;
- an administrator shares the secrets with another by opening them and encrypting them to the other's public key,
  which needs nothing from the other;
- the account key, its sealed copies and its sealed secrets go with the account, and a copy goes with its passkey
  (foreign keys, in cascade).

**A session alone does not change the keys.** Every operation that changes a key, a sealed copy, or a setting that
carries a secret needs a fresh confirmation: adding a passkey or removing one, adding or removing an unlock method,
changing the passphrase, creating or replacing the account key, creating the master key, keeping it or no longer
keeping it, sealing the platform key, sharing, and saving the platform access (its mode and panel address), the
storage or the alert channel. So does whatever gives someone the means to make such a change: replacing the recovery
codes, which sign in and then add a passkey, and creating an invitation, which makes an administrator with a passkey
of their own. Both were open to a session alone, and the second security review showed that each brought back the
whole attack: a stolen cookie got new recovery codes or a new administrator, and through them a passkey of its own. A confirmation is an assertion with user verification by a passkey of the account,
verified by the server in a ceremony bound to the account and used once (`POST /api/keys/confirm`, or the unlock
ceremony), which returns a token for one change: kept in memory, bound to the account and to the session (by the hash
of its token), valid for five minutes, sent in the header `pitrus-confirmation`, and consumed by the change. The
token is not bound to the action it allows: a passkey prompt confirms one change, whichever the browser sends with it.
A thief of the cookie never sees the token, and binding it to an action would protect against a script of the page,
which reads the keys anyway; the cost of one more parameter is left for later.

**Each route says it.** A route that writes carries `@Confirmed()`, a guard that spends the confirmation before the
request is read, or `@WithoutConfirmation(reason)`: signing in and setting up (no session yet), signing out and
forgetting the platform key held in memory (they only take away), the ceremonies that confirm, the challenge of a
possession proof, and the handover of the platform key. A test reads every route from the metadata of Nest, and fails
on a route that says neither, on an exemption whose reason is not listed in the test, and on a route that says it
needs a confirmation and lets a signed-in session through without one. Since the confirmation is spent before the
request is read, a change refused afterwards (`key_changed`, `unlock_method_exists`, a wrong field) needs the passkey
again: the message of the error says so, and the screen keeps what was typed, which is emptied only once the change
succeeds. The one
exception is adding a passkey within 15 minutes of a sign-in by recovery code (`RECOVERY_GRACE`): who signs in so has
lost their passkeys, and could otherwise never register one. A recovery code is a secret of its own, which a session
does not carry. Handing over the platform key for a procedure needs no confirmation: it changes nothing kept.

**A confirmed account key.** An account key is created or replaced "to be confirmed" (`confirmed_at` empty). It
becomes confirmed when its owner creates the master key, kept or not, or provides it to keep it, which proves they
hold the installation's secret anyway, or when another administrator vouches for it: a share, after checking its
fingerprint with its owner. Vouching is reserved to who has something to lose: when Pitrus keeps the master key, only
an administrator who holds a copy of it; else, when the platform key is sealed, only one who holds it; else, when
nothing is sealed at all, an administrator whose own key is confirmed (`not_a_guarantor`). A share must carry a secret
(`nothing_to_share`), except to vouch for a key while nothing at all is sealed. The second review showed that an empty
share confirmed a key while sharing nothing, by an administrator who held nothing. Until then, no other administrator seals a secret to it: the server refuses those copies (`key_not_confirmed`)
and the browser leaves the key out when it seals a secret for every administrator. The fingerprint is SHA-256 of the
public key's text, its first 80 bits in five groups of four hexadecimal digits, shown on the owner's account page and
on the page of the administrators, to be read aloud or compared in person. Sharing with a key to be confirmed shows
its fingerprint and the date it was made or replaced, and asks the person to tick that the owner read the same; the
request names the public key shared to, and the server refuses it if the key changed meanwhile (`key_changed`). Every
other administrator whose key no one has vouched for is shown to the others, on every page, until one of them does:
one who has no account key yet (a new administrator, whom the others may not have invited), one whose key is new, one
whose key was replaced.

**What a stolen session can still do,** and what stops it:

- it cannot register a passkey, replace the account key, add or remove an unlock method, replace the recovery codes or
  invite an administrator: no confirmation;
- it cannot overwrite a sealed copy: adding an unlock method that exists is refused (`unlock_method_exists`), and the
  passphrase is changed only by a confirmed change that replaces its copy and renews the sessions;
- the last unlock method and the last passkey of an account can never be removed;
- it cannot move the platform key to another panel address, or the storage secret to another place (ADR 0012).

**A sealed copy** is a JSON document of format `pitrus-sealed-key`, version 1:

```json
{
  "format": "pitrus-sealed-key",
  "version": 1,
  "kdf": { "name": "prf-hkdf-sha256", "salt": "<32 bytes, base64url>" },
  "cipher": { "name": "aes-256-gcm", "nonce": "<12 bytes, base64url>" },
  "ciphertext": "<base64url>"
}
```

or, for a passphrase, `"kdf": { "name": "argon2id", "salt": "<16 bytes>", "t": 3, "m": 65536, "p": 4 }`. The
plaintext is the account private key in age's text form. The AES-256-GCM key is derived:

- from a PRF output, by HKDF-SHA-256 with the salt of the copy and the info `pitrus account key sealing v1`;
- from a passphrase, normalized in NFKC and of at least 12 characters, by Argon2id (`@noble/hashes` 2.5.0) with the
  salt and costs of the copy, then by HKDF as above.

The header (format, version, derivation and its parameters, cipher, nonce), then the context of the copy (the use
`account-key`, the installation identifier, the account identifier, and the credential ID of the passkey or
`passphrase`), in a fixed order, are the additional data of the AEAD: changing any parameter, or moving a copy to
another account, another passkey or another installation, fails the opening as a wrong key would. The installation
identifier is 16 random bytes made at the first need and kept in the tool data, so that it survives a restore of the
tool, and is given to the browser with the state of the installation. The AES key is a non-extractable Web
Crypto key. A 256-bit symmetric key keeps the post-quantum resistance of what it protects. The server validates the
shape of a copy and the bounds of its costs (t from 2 to 16, m from 19 MiB to 1 GiB, p from 1 to 8), and cannot open
it.

**The PRF input** is the constant `pitrus key sealing v1`, the same for every passkey and installation. The output
still differs per passkey and per site: the authenticator mixes the input with a secret of the credential, and the
browser hashes it with a WebAuthn-specific prefix. The brief asked for a salt per usage: the separation of usages is
done one layer up, since PRF opens only the account key, and the master key and the platform key are two separate
age files. A random salt per copy separates the copies.

**The Argon2id costs** are the second recommended option of RFC 9106 (section 4): 3 passes over 64 MiB with 4 lanes.
Measured in Node.js on an Apple M1 Pro: about 0.4 s (scrypt with N = 2^17, r = 8, the other candidate, about 0.3 s
for 128 MiB). In JavaScript the four lanes run one after the other: p = 4 gains no speed, as it would with threads,
and only the memory and the passes set the cost. A phone takes a few seconds, once per unlocking; a measurement on a
phone is on the list of V5. A Worker would keep the page responsive meanwhile; it is left for later, the dialog shows
that the unlocking runs. The costs are written in each copy, so a later version can raise them for new copies without
breaking the old ones; the tests seal with small costs, and one test checks the real ones.

**Unlocking** is a ceremony of the server: the browser asks for options (a challenge limited to the passkeys of the
account, ceremony kind `unlock`), adds the PRF input, and sends the assertion without the PRF output. Only when the
server has verified the assertion does it return the material: the account public key, the copy sealed for that
passkey if it has one, the passphrase copy otherwise, and the sealed secrets of the account. The browser opens the
copy with the PRF output, or asks the passphrase in a dialog when the passkey has no copy or no PRF output. The unlock
also gives a confirmation for one change, so that an action that unlocks the keys, then changes them, asks for the
passkey once. The
server refuses a credential whose client extension results carry PRF results, and the browser removes them from every
credential it sends (`withoutPrfOutput`), which a test of each side checks. When the browser needs the PRF
output of a passkey to seal the first copy of an account key, the confirmation ceremony gives it; to seal a copy for a
passkey that cannot unlock yet, the browser evaluates PRF with a challenge of its own and sends nothing, after an
unlock that confirms the change.

**A sealed secret carries its use.** The plaintext of the age file sealed to an account key starts with a label:
`pitrus sealed secret v1`, the installation identifier and the use, `master-key` or `platform-key`, one per line. The
browser refuses a secret whose label is not the one expected (`wrong_secret`), so that a copy of the master key put in
the place of the platform key, or brought from another installation, is never handed over as the platform key. The
browser also refuses, before sealing or handing it over, a platform key that starts with `AGE-SECRET-KEY`, and the
server refuses it at the handover. The server cannot check what an age file holds: an administrator who shares a wrong
platform key, by mistake or on purpose, only makes the calls to the platform fail, and the browser checks that a
master key received opens to the installation's master public key before it uses it.

**The master key file** is the identity file of `age-keygen`: `# created:`, `# public key: age1pq1…`, then
`AGE-SECRET-KEY-PQ-1…`, which age reads as it is. Its name carries the host and the first 32 bits of the fingerprint
of the public key, `pitrus-master-key-<host>-<8 hex digits>.txt`, to tell the files of two installations apart. The
first visit makes the key pair once per page load, not each time the screen is shown, so that a file downloaded, then
the screen left and shown again, stays the right one. When Pitrus does not keep the master key, the first visit ends
only once the file downloaded is provided again and matches. The screen that receives it takes a file or pasted text, and
refuses a text without a key, an X25519 key, and a key whose public key is not that of the installation.

**Possession of the master key.** To keep the master key sealed, or to stop keeping it, an administrator provides the
key: the browser asks the server for a challenge for that action (32 random bytes, used once, valid five minutes, bound
to the account), then signs, with the certification key derived from the master key (ADR 0009), the lines
`pitrus master key possession v2`, the action (`keep` or `stop_keeping`), the account identifier, the master public
key, the installation identifier and the challenge. The server checks the signature with the certification public key
it stored when the master key was created, and consumes the challenge. A proof cannot be replayed, used for the other
action, by another account, or on another installation. A stolen session cannot delete the sealed copies of the master
key, which would leave only the file kept away from the server.

**Replacing an account key** (a lost passphrase, no passkey left with PRF) needs a confirmation: the server deletes
the old copies and the secrets sealed to the old key, stores the new key "to be confirmed" with its first copy, and
renews the sessions: every session of the account closes, this one included, and the browser that confirmed gets a new
one, so that a thief who copied the cookie of this very session loses it too. The new session is one of a passkey,
since a passkey has just confirmed: the grace of a recovery code does not start over with it. The administrator then gets the secrets back from another administrator,
who checks the new fingerprint, or provides the master key again. If no administrator holds a copy of the master key
any more, Pitrus no longer counts it as kept: the settings say so, and that providing the key keeps it sealed again.
Changing the passphrase renews the sessions the same way. The last unlock method of an account cannot be removed, nor the
last passkey (`last_unlock_method`, `last_passkey`).

**The limits.** The ceremonies of a signed-in administrator (unlock and confirm) are limited to 30 per minute and per
address, above the 10 of the sign-in: each change asks for one, and an answer must be signed by a passkey of the
account, which no number of attempts forges.

**The platform API key in the server** lives only in memory, for one session, for 15 minutes at most
(`PLATFORM_KEY_LIFETIME`): a timer and a check of the clock at each use forget it, and so do signing out, the end of the
session, closing the other sessions, a change of access mode and the end of the process. The server holds it as a
`Secret` of the core, which never prints. It is never written to the tool data, a log, an error or the audit log.

**In the browser**, no secret is kept in Vue's state, in `localStorage`, `sessionStorage` or IndexedDB. Passphrase
and key inputs are not bound to the state: their value is read when the form is sent, and the input emptied. The
master key pair of the first visit lives in a variable of its module until it is recorded or the page reloads. Opened account keys and
secrets live in an object of the unlock flow and are dropped when the gesture ends. The PRF output is copied once, and
the copies the browser returned are filled with zeros.

## Consequences

- The server holds, for each administrator: an account public key, sealed copies it cannot open, and age files it
  cannot open. A leak of the tool data or the tool backup gives none of the secrets.
- Each change of the keys or of a setting with a secret asks for the passkey, even a minute after signing in. A
  browser that asks for a passkey without PRF support still confirms; how Safari and Firefox present these prompts is
  on the list of V5.
- Whoever writes to the tool data can do what this ADR forbids the API: replace an account public key and mark it
  confirmed, so that the next administrator who seals a secret for everyone seals it to that key, or put back an older
  sealed copy, which opens with the passphrase it was sealed with. What the AEAD and the labels still stop: a copy moved
  to another account, passkey or installation, a master key put in the place of the platform key, a false master key.
  Writing to the tool data is having the server, outside the threat this ADR addresses; but a forged tool backup,
  restored, is a way to it, which the signature of the tool backup closes (step S21). A browser that remembered the
  fingerprints it vouched for would also see the swap; it is left for later.
- The departure of an administrator is not handled: no route removes an account, and a master key an administrator
  has seen cannot be revoked; only a new master key, for the backups made after it, protects against them. Steps S16
  and S24 take it up.
- What a browser cannot guarantee, and the documentation says: a string (a passphrase, a key in text form, the
  platform API key) cannot be wiped in JavaScript, and stays in memory until the garbage collector reuses it; the
  developer tools of the page show the private field `#text` of a `PrivateKey` of the core; an extension that can read
  the page reads what the page reads. Pitrus shortens how long a secret lives, it does not make it unreadable.
- As ADR 0007 says, this does not protect against an attacker who controls the server: it can serve a script that
  sends the secrets, or replace an administrator's account public key with its own before another administrator
  shares the keys. The documentation keeps advising an interface that is not exposed to the Internet.
- An administrator whose devices lack PRF depends on a passphrase, which can be guessed offline from a stolen copy:
  Argon2id slows each guess, and the 12 characters are a floor, not a guarantee.
- A passkey registered after the keys were protected cannot unlock them until its owner lets it, from the account
  screen, with another method; a passkey without PRF never can, and the account falls back on the passphrase.
- Sealing, the secrets, the key file and the possession proof are pure functions written in `apps/web/src/keys`,
  where S15 could work; they belong to the core and move there after step S06. The possession message is written
  twice, in the browser and in the server, until then.
- The format is versioned: a version 2 can change the derivation or the cipher, and a later browser could reseal old
  copies at the next unlocking; S15 writes and reads version 1 only.

## Alternatives considered

- **Seal each secret directly with each passkey and passphrase.** Simpler, but sharing with another administrator
  would need that administrator present with each of their passkeys, and each new passkey would reseal every secret.
- **Seal to the account key with X25519 only, or seal the account key with an asymmetric key derived from PRF.** It
  would drop the post-quantum resistance of the master key to that of X25519.
- **A PRF input per secret or per installation.** It changes nothing to the strength: the authenticator's secret is
  per credential already, and PRF opens one thing, the account key.
- **scrypt for the passphrase.** As good for this use, about as fast; Argon2id is the recommendation of RFC 9106 and of
  OWASP, and `@noble/hashes` has both.
- **The server opens the keys.** Set aside by ADR 0007.
- **A session that confirms by its age alone (a sign-in in the last few minutes).** A stolen cookie is often fresh;
  only an assertion of a passkey proves the person is there.
- **A confirmation that allows several changes for a while.** Fewer prompts, but a token stolen with the session would
  allow them all; one change per assertion keeps each change in sight.
- **Confirm a key by trust on first use.** Grace's first key would be trusted without a check, which is the moment a
  stolen session would replace it.
- **Keep the platform API key in the server for the whole session.** A session lasts up to twelve hours; a procedure
  takes minutes. 15 minutes covers a procedure and its follow-up, and a new one unlocks again.

## Amendment of 2026-12-24

This decision is now the **strict** level, that of every installation that did not choose
([ADR 0054](0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md)). At the **simple** level, the browser remembers the
account key in IndexedDB, closed by a key of its own and a half held by the server, and its signature stands for the
passkey on the gestures ADR 0054 lists.

At both levels:

- the passkey just registered for a new account confirms the creation of its account key;
- the settings of the first visit are saved under one confirmation;
- a change of the panel's address keeps the sealed platform key when the browser seals it again in the same request;
- `keys_unlocked` in the audit log says when a browser that remembers the keys received the sealed forms again.

## Amendment of 2026-12-26: the passphrase may sign in, and confirm

[ADR 0057](0057-let-each-person-choose-how-they-sign-in.md) makes the passphrase of an account its password, when its
owner chooses to sign in with one. The sealed copy keeps its format and its name, `passphrase`; the same run of Argon2id
also gives, under another HKDF info, the key that signs in.

- A confirmation is a passkey's assertion, or the signature of the password's key with the TOTP code when the account
  has one. The token does not change.
- `last_passkey` becomes a rule on the last way to sign in; `last_unlock_method` stays.
- A proof that the browser holds the master key may also replace an account key that no longer opens, from the rescue
  file: the new key is then confirmed by that proof, and receives the master key and the agents' signing keys at once.
