# 0028. Check every outbound address of the server, when it is saved and when it is reached

- Status: accepted
- Date: 2026-12-20
- Amended by [0034](0034-call-listed-public-hosts-in-clear-in-development.md)

## Context

The server calls addresses that an administrator enters: the platform's panel (`platform_access`), the S3 endpoint
(`storage`), the alert channel (`alert_channel`), and, from step S16, the heartbeat address of each agent, which the
agent calls but the server saves. ADR 0012 left open whether these may use `http:` or point to an internal address
(steps S16 and S20).

Two risks come with them:

- **A request steered inside.** An address set to the cloud provider's metadata service (`169.254.169.254`), to the
  loopback of the server's container, or to a service of the platform's network makes the server send a request
  there, with an API key or a signed request, and maybe show part of the answer in an error. A saving needs a fresh
  passkey confirmation (ADR 0011), but a name can be made to resolve elsewhere after it was saved.
- **A secret sent in clear.** The panel's API key, the storage's signed requests and the content of an alert cross the
  network: over `http:` on the Internet, anyone on the way reads them.

On a single server, Pitrus and Dokploy share `dokploy-network`, where the panel answers at `http://dokploy:3000`
without TLS: refusing every `http:` address would send that traffic out to the public address and back.

## Decision

### The rule

The core classifies an address (`packages/core/src/outbound/`), without side effects, so that the server and the
browser give the same answer:

- Only `http:` and `https:`, without user, password, query or fragment (as `serviceAddress` of ADR 0012 already
  requires).
- **Always refused**, whatever the scheme: loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`, which holds
  the metadata services, `fe80::/10`), the metadata services that sit in private ranges (`100.100.100.200` of Alibaba
  Cloud, in the shared space; `fd00:ec2::254` of AWS in IPv6), unspecified (`0.0.0.0/8`, `::`), multicast
  (`224.0.0.0/4`, `ff00::/8`), the reserved `240.0.0.0/4` and broadcast.
- **`https:`** goes to any other address, public or private.
- **`http:`** goes only to a private address: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, the shared space
  `100.64.0.0/10` (a VPN such as Tailscale, a carrier's NAT), and the unique local `fc00::/7`.
- An IPv6 address that carries an IPv4 one is classified by the IPv4 one: mapped (`::ffff:a.b.c.d`), compatible
  (`::a.b.c.d`), NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`). `::ffff:169.254.169.254` is link-local.
- Every other address is public, including special ranges that no service of a Dokploy server should be on, which
  `https:` may reach and `http:` may not: `192.0.0.0/24`, the documentation ranges, the benchmarking
  `198.18.0.0/15`, local NAT64 `64:ff9b:1::/48` and Teredo `2001::/32`. A refusal of them would add nothing that
  `https:` does not already require.
- Loopback is allowed only when the server is started with `PITRUS_ALLOW_LOOPBACK_ADDRESSES=true`, for development and
  the tests that run a fake service on the machine; it is never set in the catalog template.

A refusal is a neutral code (`address-scheme`, `address-refused`, `address-in-clear`), which the interface turns into a
sentence that says what to enter instead.

### When it is checked

- **When the settings are saved**, by the server: the address as written (a literal IP address is classified at once),
  then each address its name resolves to. A name that does not resolve from the server is kept: it may resolve only in
  the network where it is used, and the next check catches it.
- **When a connection opens**, in every HTTP client of the server: the client resolves the name through a `lookup`
  that refuses the connection if any address the name resolves to is refused. Node's `net.connect` calls `lookup`
  for names only, so a literal address is classified before the request. Dokploy's client, the S3 storage and the
  server's alerts pass it to undici's `Agent({ connect: { lookup } })`, the dispatcher of their `fetch`;
  a later client on Node's `http` would pass the same `lookup` to `http.Agent({ lookup })`. Redirects are not followed: an answer `3xx`
  is an error, so that an allowed address cannot send the request to a refused one.
- The core gives the wrapper (`guardLookup`), typed without Node's types: each Node program passes it `dns.lookup`.

### Where

- The storage client (`packages/storage-s3`) takes the rule as an option and applies it to every request; the server
  sets it.
- The Dokploy client (`packages/platform-dokploy`) takes the same rule. So does the monitoring (step S20): the storage
  it reads, and the alerts it posts through `guardedFetch` (`apps/server/src/outbound`), which refuses an address as
  written, and a name that resolves to a refused address when the connection opens.
- The heartbeat address of an agent is checked when it is saved: the agent calls it, the server never does.
- **Not in the agent, in v1.** Its addresses (storage, heartbeat, alerts) are the ones the server checked when they
  were saved. Checking them again at each connection would need a setting of its own, to allow the loopback of its
  integration tests, in a settings schema that every procedure redeploys. What a changed name would steer there is
  small: a heartbeat without secret, an alert's text, and signed S3 requests that are good only for the host they
  name. The agent reads no answer that a person sees.

### On a single server

When the interface and the panel are on the same server, the access screen proposes `http://dokploy:3000`, the panel's
address in `dokploy-network`, which the rule allows: its name resolves to a private address of the network.

## Consequences

- An address that only a public `http:` reaches cannot be entered: the panel must be reached by `https:`, or inside
  the platform's network.
- A test or a development setup that calls a service on the machine sets `PITRUS_ALLOW_LOOPBACK_ADDRESSES=true`;
  the end-to-end tests of the interface save names in `.invalid`, which do not resolve and are kept.
- A name that resolves to a public and to a private address over `http:` is refused: every address must pass.
- Amends ADR 0012, which left the question to S16 and S20.

## Alternatives considered

- **`https:` only.** Simpler, but sends the traffic of a single server out and back, and refuses storages and panels
  that a VPN reaches in clear inside its own encryption.
- **A check at saving only.** A name can resolve elsewhere afterwards (DNS rebinding); the connection is what counts.
- **A list of allowed hosts set by the administrator.** One more setting to explain, which would still need the same
  refusals for loopback and link-local.
- **Allowing single-label names over `http:` without resolving them.** A name is only a name: what is reached is the
  address it resolves to, which the rule classifies anyway.
