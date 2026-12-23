# 0007. Open the master key in the browser, and keep the core runnable there

- Status: accepted
- Date: 2026-12-19

## Context

The repository foundation left a question open: does the core also run in the browser? The answer follows from
where the keys of section 6 of the specification are opened.

What the interface does with keys (specification, sections 3.1, 4.4 and 6):

- **At installation**, it creates the master key pair (hybrid, ML-KEM and X25519), has the administrator download the
  private key, then keeps it sealed by default, or not at all when the administrator chooses to provide it at each
  restore.
- **To install an agent**, it opens the master private key, derives the certification key (Ed25519) from it, and
  signs the agent's public signing key: the agent certificate.
- **To restore**, it opens the master private key, opens with it the sealed private keys of the chains the restore
  needs (the chain of the backup, the next one, and further when uploads lagged), and passes those chain keys to the
  restore job through its variables.
- **For every procedure with a sealed key**, it unseals the platform API key for the time of the procedure.
- **To show the restore window and check a repository**, it verifies agent certificates and signed indexes. This
  needs public keys only: the certification public key, and the agents' public signing keys.

Sealing uses a passkey's PRF extension, or a passphrase when the device does not support PRF (section 9.1). The PRF
output is a client extension output (`AuthenticationExtensionsClientOutputs.prf.results`): the browser's script
receives it, and the server only sees it if that script sends it. The specification even advises to leave it out of
a credential sent to a server when it derives keys used on the client side only, and warns that
`PublicKeyCredential.toJSON()` includes it (W3C Web Authentication Level 3, Recommendation of 2026-08-25, "Pseudo-random
function extension (prf)", https://www.w3.org/TR/webauthn-3/#prf-extension). A passphrase, like a key file the
administrator provides, is also typed or picked in the browser.

So each of these secrets starts in the browser. Either the browser opens the keys itself, or it sends the PRF
output, the passphrase or the key file to the server, which opens them there.

The stream encryption of the core, chosen in ADR 0002, already runs on the web platform alone: web streams, Web
Crypto, and plain JavaScript libraries. The certification key and the certificates (S04) are in the core too.

## Decision

- **The master private key is generated, unsealed and used in the browser only.** It never reaches the server
  process, as it never reaches an agent or a job (section 6). The browser:
  - generates the master key pair, offers the private key as a download, seals it with the key derived from the
    passkey's PRF output or from the passphrase, and sends the sealed key and the public key to the server, which
    stores them as opaque values;
  - for a procedure that needs it, receives the sealed master key (or reads the key file the administrator picks),
    unseals it, and does the work that needs it: it signs the certificate of a new agent, or opens the sealed chain
    keys the server read from the repository and returns the chain private keys to the server, which passes them
    to the restore job;
  - certifies an agent's signing key, whose key pair the server creates: its private key reaches the agent through
    the agent's settings, which the server writes on the platform anyway (section 4.4), and only the public key goes
    to the browser to be certified;
  - unseals the platform API key with the same passkey or passphrase and sends it to the server for the time of the
    procedure: the server is the one that calls the platform.
- **The server verifies certificates and indexes**, with public keys only. A new installation that has only the
  master key derives the certification public key in the browser, once, and gives it to the server.
- **The core runs on the web platform.** The code of `packages/core` outside its tests uses neither Node.js modules
  nor Node.js types: the browser imports it for the keys, the encryption, the sealing and the certificates, and the
  agent and the server import the same code. That code is everything in `packages/core/src` but the tests
  (`*.test.ts`) and their helpers (`*.test-support.ts`); the fakes and contract checks of the seams
  (`src/testing`, exported as `@pitrus/core/testing`) are part of it, so that the interface's tests can use them.
  Three checks hold it, all run by `pnpm check`:
  - TypeScript: the build of the package (`packages/core/tsconfig.build.json`, the `build` task) excludes the tests
    and sets `types` to `[]`, so that a Node.js global (`Buffer`, `process`) or a `node:` module does not
    type-check, and `lib` to `["es2024", "webworker"]`. TypeScript has no library of exactly the web APIs that
    browsers and Node.js share; `webworker` is the nearest: it declares web streams, Web Crypto, `TextEncoder` and
    `fetch`, and leaves out the APIs of a page, `document`, `window` and `localStorage`, which then do not
    type-check either. The tests keep the Node.js types (`packages/core/tsconfig.json`, the `typecheck` task).
  - ESLint: a block of `eslint.config.js` limited to the same files sets `no-restricted-globals` on `window`,
    `document`, `localStorage`, `sessionStorage`, `navigator`, `location`, `self`, `importScripts`, `postMessage`,
    `indexedDB` and `caches`: the globals of a page, and those of a worker that `webworker` declares and Node.js
    lacks or has otherwise. The list is written by hand: the workspace has no package of globals per environment.
  - dependency-cruiser: the rule `core-imports-no-node-module` of `.dependency-cruiser.js` refuses, from
    `^packages/core/src/` except `\.test(-support)?\.ts$`, any dependency of type `core`: a Node.js built-in
    module, with or without the `node:` prefix. A relay module inside the core is itself under the rule.
- The ports of the core that carry bytes use web streams (`ReadableStream<Uint8Array>`), as ADR 0002 does; an adapter
  converts Node.js streams at its edge.

## Consequences

- Neither the master private key nor what opens it (the PRF output, the passphrase, the key file) ever reaches the
  server: not in its memory, its logs, its errors, a crash dump, its database or the tool backup. The server stores
  the sealed master key, which it cannot open. The private keys of the chains a restore needs still pass through the
  server, then through the platform, to the restore job, as section 6 describes; the reserve of section 4.5 (the job
  creates a disposable key pair, and the browser seals the chain keys to it on the repository) would keep them off
  both, if that passage became unacceptable.
- This protects against what leaks from the server, not against an attacker who controls it: a server that serves
  its own script can make the browser send it the key at the next unsealing. The documentation keeps recommending an
  interface that is not exposed to the Internet (section 6).
- One implementation of the keys, the encryption, the sealing and the certificates, shared by the browser, the
  server and the agent, and tested once. The web interface (`apps/web`) imports `@pitrus/core`.
- The configurations above are those the encryption (ADR 0002) brought, with `importScripts`, `postMessage`,
  `indexedDB` and `caches` added to the ESLint list with the interfaces of the seams. Each check was tried on a file
  that breaks it: an import of `node:fs` fails the build and dependency-cruiser, a use of `Buffer` fails the build
  only (dependency-cruiser sees imports, not globals), and the worker globals fail ESLint.
- The core can no longer use a Node.js facility, even a convenient one (`Buffer`, `node:crypto`, Node.js streams):
  it uses Web Crypto, `Uint8Array`, `TextEncoder` and web streams, which Node.js has too. A dependency of the core
  must run in browsers as well; neither check sees inside a dependency, so its review says so.
- The browser must strip the PRF output from the credential it sends to the server to sign in or unseal (it is in
  the output of `toJSON()`), and send nothing derived from it: a test of S15 checks the requests.
- The work in the browser costs time on a slow device: unsealing and opening a few chain keys is a few hybrid
  decryptions of small objects, not a stream of gigabytes. Decrypting backups stays on the restore job.
- Section 6 of the specification gains the rule that the master private key is opened in the browser only.

## Alternatives considered

- **The server opens the keys.** The browser would send the PRF output, the passphrase or the key file to the
  server. One runtime for all the cryptography, but the master private key would sit in the server's memory at each
  restore and each agent installation, one log line or error away from a leak, for no gain: the browser already
  holds what opens it.
- **A browser-only package for the keys.** It would duplicate, or split off, the key and format code that the agent
  and the server also need, and two implementations of a format drift apart.
- **Only part of the core runnable in the browser.** A rule on a few folders is harder to state and to check than
  one on the whole core, and the core has no reason to use Node.js: it computes without side effects, and its effects
  go through ports.

## Amendment of 2026-12-21: the browser creates the agent's signing key

The decision above says the server creates an agent's key pair before the browser certifies its public key.
[ADR 0027](0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md) changed it: the browser creates the
agent's signing key, certifies it, and seals its private key for every administrator; the server never holds it in
clear. The rest of this record stands.
