# 0009. Certify agents with a key derived from the master key, and sign the exact bytes of each document

- Status: accepted
- Date: 2026-12-19

## Context

age encrypts but does not tell who wrote a file, and the master public key is public: anyone who can write in the
bucket can drop a backup or a segment encrypted for a chain's key, and a database restored from a forged backup can
run commands (`archive_command`). The specification therefore signs each chain's index with a key of the agent,
certified by a key derived from the master key, the root of trust (sections 4.4 and 6). An installation that holds
only the master key derives the certification key, checks the agents' certificates, then their indexes, and trusts no
object before that (repository takeover). Trusting the first agent key found in the bucket was set aside: whoever
writes in the bucket could replace it before a takeover.

Where each key lives (ADR 0007): the master private key is opened in the browser only; the browser derives the
certification key and certifies an agent's public key, whose key pair the server creates; the agent holds its signing
private key in its settings and signs its indexes and its state; the server verifies certificates and indexes with
public keys only.

The core runs in Node.js and in browsers (ADR 0007). Two ways to sign with Ed25519 run in both:

- **Web Crypto**: Ed25519 is in Node.js and in current browsers, but a key derived from bytes can only be imported in
  PKCS #8, its API is asynchronous, and each engine verifies with its own library: Ed25519 libraries have long
  disagreed on the edge cases of verification, non-canonical encodings and small-order points (Chalkias, Garillot and
  Nikolaenko, "Taming the many EdDSAs", SSR 2020).
- **@noble/curves and @noble/hashes**, audited, in plain JavaScript, already in the lockfile at 2.5.0 through
  age-encryption (ADR 0002): no new code in the supply chain, the same result in every runtime, synchronous, and
  HKDF and incremental SHA-256 (ADR 0008) from the same author.

## Decision

### Keys

- **Library**: @noble/curves 2.5.0 for Ed25519, @noble/hashes 2.5.0 for HKDF and SHA-256, direct dependencies of the
  core at the version age-encryption already uses.
- **Certification key**: HKDF-SHA-256 (RFC 5869) with:
  - IKM: the 32 bytes that the master private key's text encodes (the data of its Bech32 text
    `AGE-SECRET-KEY-PQ-1...`, from which age expands the ML-KEM and X25519 keys);
  - no salt (RFC 5869 then uses 32 zero bytes);
  - info: the ASCII text `pitrus certification key v1`, versioned: another derivation would take another label and
    give another key;
  - length: 32 bytes, the secret key of an Ed25519 key (RFC 8032).

  The derivation is deterministic: the same master key gives the same certification key in every browser and in
  Node.js, and nothing about it is stored. HKDF separates it from what age derives from the same seed.

- **Test vector**, in `packages/core/src/trust/certification.test.ts`, also checked against `hkdfSync` and the
  Ed25519 of OpenSSL through `node:crypto`. Its master key is made from the bytes 0 to 31, so it is public by
  construction and protects nothing:

  | Value                                      | Bytes, in hexadecimal, or text                                                  |
  | ------------------------------------------ | ------------------------------------------------------------------------------- |
  | seed of the master private key             | `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f`              |
  | master private key, as age writes it       | `AGE-SECRET-KEY-PQ-1QQQSYQCYQ5RQWZQFPG9SCRGWPUGPZYSNZS23V9CCRYDPK8QARC0S5DYVQQ` |
  | output of HKDF, the Ed25519 secret         | `cb8d2ecca8897dedd67770808a8fcac124215884fe4bc440b8913db9d3bdc124`              |
  | certification public key                   | `9f10ad68a7eec32562a7624d37daf4ced581ca853e1e940018b7e770dd7b8c6c`              |
  | certification public key, as Pitrus writes | `pitrus-sign-pub1nug26698ampj2c48vfxn0kh5em2crj598c0fgqqcklnhphtm33kqz0u54l`    |

- **Text of the keys**, in Bech32 with its checksum, as age writes its own: a verifying key (public) is
  `pitrus-sign-pub1...` in lower case; an agent's signing key (private), in its settings, is
  `PITRUS-SIGN-SECRET-1...` in upper case. A damaged text fails at once, and no message quotes it.
- **Secrets**: a `SigningKey` never shows its secret (string, JSON, inspection give a placeholder); its text comes
  out only as a `Secret`, for the agent's settings. The certification key has no text form: it is derived when
  needed, in the browser.
- **Verification**: strict RFC 8032 (`zip215: false`): a signature or a key in a non-canonical encoding is refused,
  so that no one but the signer can turn a valid signature into another (a signature whose R is written with y + p,
  or whose s is s + L). The signer itself can still make a second valid signature of the same document: @noble/curves
  checks the equation with the cofactor, so R + T, with T of order 4, verifies too. That gives it nothing it could not
  do by signing again. OpenSSL, which checks the equation without the cofactor, refuses such a signature: Pitrus
  verifies with @noble/curves everywhere, in Node.js and in browsers, so that its readers agree with each other. A
  verifying key of small order is refused too, when its text is read, and by the strict mode of the verification:
  under the permissive rules of ZIP-215, the neutral point as a key accepts one same signature for every message.

### Certificates

- `<agent>/agent` holds the agent's certificate: a signed document of type `agent-certificate` with `agent` (its
  identifier, checked against the folder), `signingKey` (its verifying key) and `issued`, signed by the certification
  key.
- An agent has one signing key for its whole life. A new key goes with a new agent identifier, so that the indexes
  signed by the old key stay verifiable; the certificate is never replaced.

### Signed documents

- Three types: `agent-certificate`, signed by the certification key; `index-part` and `agent-state`, signed by the
  agent's key.
- The signature covers the **exact bytes stored**, not a canonical form. A file is the payload, a line feed, and one
  line of signature:

  ```text
  {"format":1,"type":"index-part",...}
  pitrus-signature-v1 ed25519 <signature: 86 characters of base64url without padding>
  ```

  The signed message is `pitrus-signature-v1`, a line feed, the type, a line feed, then the payload: a signature made
  for one type never verifies as another, whatever the JSON claims.

- A reader checks the signature over the bytes it downloaded, then parses them, never the reverse; then checks the
  format version and the type, then every field (ADR 0008), then that the document belongs where it was found (its
  agent, database, chain and part number are those of its key). A document is at most 4 MiB.
- Why the exact bytes: JSON has no single serialization (order of fields, spaces, escapes, numbers), and a canonical
  form (RFC 8785) would have to be implemented the same way in the agent, the server and the browser, forever. With
  the exact bytes, the writer serializes once, the reader verifies before it parses, and the stored file is what was
  signed, readable by a person.

### What the verification detects, and what it cannot

The verification (`verifyRepository`) starts from the certification public key, checks each agent's certificate,
then its state and its indexes with the agent's key, then each object against its index. It returns the issues, the
keys that no verified document lists (never used), and the progress it saw (the sequence of each state, the number of
parts of each index), which the interface keeps for the next verification.

- **An object absent from the indexes** (dropped by someone who writes in the bucket, even encrypted for the right
  chain key): listed as unlisted, never used; a restore opens only objects a verified index lists.
- **An object modified or replaced**, even by a valid age file of the same size encrypted for the chain's public key:
  refused by its size before decryption, or by its digest at the end of its stream.
- **A document signed by a key the certification key did not certify**: an index part is refused, and the parts
  after it; a certificate signed by another key makes the whole agent untrusted.
- **An index replaced by an older version, signed too (rollback).** Each part names the digest of the one before, so
  an older index is a shorter one: its last parts are missing. Pitrus detects it:
  - when the agent's state records more parts for that chain than the index has;
  - when an earlier verification saw more parts, or a higher state sequence: the interface keeps that progress.

  It cannot detect it when the state is rolled back together with the indexes, consistently, and the verification
  has no memory: a takeover, or the first verification. Every document left is genuine, and nothing forged can be
  added, so the harm is a shorter restore window, not a forged restore; the only sign is the time of the state, which
  stops changing as for an agent gone silent (section 3.6), and the agent itself rewrites its state and continues its
  indexes at its next upload.

- **An object deleted by someone who writes in the bucket.** Pitrus detects it when a verified index lists it
  (missing object: the restore window gets a hole there), when the agent's state or an earlier verification knows its
  chain (missing index), and when an earlier verification saw its agent (missing documents). It cannot detect, without
  memory, the deletion of everything an agent wrote, nor of a whole chain together with a state rolled back to before
  it: what is gone leaves no trace. Only the bucket protects against it: versioning, object lock, and keys that
  cannot delete (section 6).
- An object deleted by a lifecycle rule of the bucket looks like any deleted object. The verification reports what
  is missing; telling a deletion by retention from an attack is the work of step S19, which knows the rules.

## Consequences

- An installation that holds only the master key verifies a whole repository, and restores every object: the test
  `verifies a whole repository from the master key alone` in `packages/core/src/repository/verification.test.ts`
  does it on two agents, three databases and a change of chain.
- The server verifies with public keys only; with the master key, in the browser, the verification also opens each
  chain's sealed key and checks it against the chain's public key.
- The interface must keep the progress of its last verification in its database to detect rollbacks and deletions
  after a takeover's first verification, and prune it of the chains it deletes and the agents it removes. It keeps
  the indexes it verified too, so that the next verification reads only their new parts (ADR 0008).
- A compromised agent can sign anything for its own databases: the certificate limits it to its own folder, not to
  the truth. What it cannot do is read the backups (it holds no chain private key after a chain starts) or sign for
  another agent.
- The certification key is derived from the master key: changing the master key changes it, and every agent must be
  certified again.
- The core depends directly on @noble/curves and @noble/hashes; Renovate raises them with age-encryption.

## Alternatives considered

- **Web Crypto for Ed25519 and HKDF.** No dependency, native speed. But importing a derived Ed25519 key needs a
  PKCS #8 wrapper, every call is asynchronous, each engine verifies the edge cases with its own library, and
  Web Crypto has no incremental SHA-256 for the digests (ADR 0008), so @noble/hashes would be needed anyway.
- **The master key signs the indexes itself.** It would have to be open on the agent, which never holds it.
- **The certification key generated, stored sealed.** A takeover with the master key alone could not find it; a
  derivation needs nothing stored.
- **A certificate that the agent may renew with a new key, under the same identifier.** The old indexes would then
  need the old certificate too; a new identifier keeps one certificate per agent.
- **A signature over a canonical form of JSON, or a JWS envelope (base64 of the payload).** The canonical form must be
  the same everywhere forever; the envelope hides the document from a person reading the bucket. Signing the exact
  bytes needs neither.
- **A hash chain across all the agent's documents, or a transparency log**, to detect a consistent rollback without
  memory. Heavier, and the agent can still be rolled back as a whole by whoever controls the bucket; the
  progress the interface keeps covers the case after the first verification.
