# 0004. Sign in to the interface with passkeys only, with recovery codes, in server-side sessions

- Status: accepted
- Date: 2026-12-19

## Context

Lock V1 of the v1 plan: the maintainer chose passkeys alone (specification, section 9.1, "Connexion à l'interface").
Local accounts, one role (administrator), no password; recovery codes given when an account is created; the first account
needs the setup token that the template generates; the others come from single-use invitation links. WebAuthn needs a
secure context and a domain name: HTTPS, or `http://localhost`, never an IP address. The interface is the most
sensitive service of an installation (section 6), and its security is assembled from recognized libraries
(section 4.6).

## Decision

**Passkeys.** SimpleWebAuthn (`@simplewebauthn/server` and `@simplewebauthn/browser` 14.2.0) runs the ceremonies.
Passkeys are discoverable credentials with user verification required, so that signing in asks for no name; no
attestation is requested. The origin (`PITRUS_ORIGIN`) and the relying party identifier (`PITRUS_RP_ID`, the host of
the origin by default) come from the configuration. The server refuses to start when the origin is an IP address, or
uses plain HTTP on a host other than `localhost` or a subdomain of it, and says how to fix it.

**Ceremonies.** The options of a ceremony and its answer are two requests. The challenge stays on the server for five
minutes, in the tool data, tied to a random token in a cookie, and is used once.

**Accounts.** The first account needs the setup token (`PITRUS_SETUP_TOKEN`, at least 32 characters), compared in
constant time, and only while no account exists. An administrator creates invitation links: a token of 256 bits,
valid 72 hours, used once, carried in the fragment of the link (`/invitation#token`) so that it reaches no server log
and no Referer. Each new account gets ten recovery codes of 80 bits (16 characters of Crockford's base32), shown
once; signing in with one uses it up and asks to register a new passkey. An administrator can register more passkeys
and replace the recovery codes. Signing in with a recovery code, registering a passkey and replacing the recovery
codes close the other sessions of the account, since the passkey they stand in for may be lost or stolen; the screen
says so. A passkey whose identifier is registered already is refused.

**Sessions.** A session is a random token of 256 bits in a cookie `__Host-pitrus-session`, `Secure`, `HttpOnly`,
`SameSite=Strict`, on the path `/`. The tool data keeps only its SHA-256 hash, as for every token and code, which are
too random for a brute force. A session ends after two hours without a request, after twelve hours in any case, and at
sign-out.

**Requests.** helmet sets the headers: a content security policy with no inline script or style and nothing from
another origin, no framing, no referrer, HSTS over HTTPS. A request that changes something must come with the
configured origin in its `Origin` header. `@nestjs/throttler` allows 300 requests a minute from one address, and 10 on
the routes that try a secret (setup token, passkey, recovery code, invitation). The address of a client comes from
`X-Forwarded-For` only through the proxies of `PITRUS_TRUST_PROXY` (loopback and private networks by default, where
the proxy of the platform runs).

**Audit log.** It records account creations, sign-ins, failed sign-ins, sign-outs, refused setup tokens, invitations,
new passkeys and replaced recovery codes, with the account, the address and the time. The details of each action are
closed values typed by action, so that no secret fits in them: never a token, a code, a session or a challenge.

## Consequences

- Nothing to steal that opens an account from a copy of the tool data alone: hashes of random tokens, public keys.
- A change of domain makes passkeys unusable: the recovery codes sign in again, then new passkeys are registered
  (section 9.1). The sealed keys of step S15 will need sealing again.
- The interface needs a domain over HTTPS from the first visit. The domain that the platform generates for a template
  (`sslip.io`, HTTP only on Dokploy v0.31.12) is refused at start-up: the template (step S22) and its documentation must
  explain how to attach one.
- Browsers accept `Secure` cookies on `http://localhost`, which the end-to-end tests use; Safari has refused them in
  some versions, which the trial of step S15 on Safari will show.
- Rate limits live in memory: they reset when the server restarts, and hold for one instance only, which is the shape
  of the template.
- Limit: by default, `PITRUS_TRUST_PROXY` trusts every peer of a private network, not only the proxy of the platform.
  Any of them, such as a container on the same Docker network, sets the address of the client through
  `X-Forwarded-For`: it gets round the limit per address (12 attempts from 12 addresses never meet a 429), and it
  writes a false address in the audit log. The secrets are random enough that this is no direct danger. Step S22
  hardens it, by trusting only the address of the platform's proxy.

## Alternatives considered

- **Sessions signed in the cookie, without server state**: no way to end a session at sign-out or on a stolen cookie.
- **`express-session`**: a store to write for SQLite and a signed cookie for an identifier that is random already.
- **A username before the passkey**: it gives away which accounts exist, and discoverable credentials make it
  unnecessary.
- **A password with a second factor, or OpenID Connect**: set aside by the maintainer in section 9.1.

## Amendment of 2026-12-21: only the platform's proxy is trusted, and a refused start says why

Step S22 lifts the limit on `X-Forwarded-For` and changes what a refused start does:

- The default of `PITRUS_TRUST_PROXY` trusts the loopback alone, no longer every private network (ADR 0039).
- The setting may name the proxy of the platform by its host name, resolved every 30 seconds; the template names
  `dokploy-traefik`, so that no other peer of `dokploy-network` sets the address of a client (ADR 0039).
- A server whose settings are refused, such as the generated domain over plain HTTP, no longer exits: it keeps
  listening, opens no tool data, and serves a page that says which setting to change and how (ADR 0038).

## Amendment of 2026-12-26: a passkey is advised, no longer the only way in

[ADR 0057](0057-let-each-person-choose-how-they-sign-in.md) lets each account choose between a passkey, a password with
a TOTP code, and a password alone. It takes up again two alternatives this record set aside:

- **a password with a second factor**: the password never leaves the browser, which answers the server's challenge with
  a key derived from it; the tool data holds that key's public half, and the TOTP secret;
- **a name before the sign-in**, for an account with a password only: the server answers the same thing for a name it
  does not know. A passkey still asks for no name.

A copy of the tool data still signs in to nothing by itself, but the password of an account can be guessed from it, one
run of Argon2id for each guess. The recovery codes are made with the rescue file, no longer with the account. After a
sign-in with a recovery code, a password or a TOTP may be set within the 15 minutes, as a passkey may. Sessions, HTTPS,
the setup token and the invitations do not change.
