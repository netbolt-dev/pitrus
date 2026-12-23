# 0039. Trust only the platform's proxy, by its name, for the address of a client

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-21, a container that takes the proxy's name on the platform's network, what Pitrus assumes of
  those who deploy on Dokploy, and what bounds it; each resolution of a name bounded to 5 seconds, one at a time (see
  "Amendment of 2026-12-21" below)

## Context

The server learns the address of a client from `X-Forwarded-For` through the proxies of `PITRUS_TRUST_PROXY` (ADR
0004). Until now the default trusted the loopback and every private network, where the proxy of the platform runs. On
Dokploy every service of `dokploy-network` is a peer on a private network: a compromised application, or any container
on that network, could reach the interface directly and claim any address. It gets round the limits per address (12
attempts from 12 claimed addresses never meet a 429) and writes a false address into the audit log. ADR 0004 recorded
this limit and left its fix to step S22.

What Dokploy v0.31.12 does (revision `62552c32`):

- Its proxy is a Traefik container named `dokploy-traefik`, on `dokploy-network`, on each server Dokploy manages. It
  publishes its ports in host mode, so it sees the real address of a client.
- A template's domain routes to the service on `dokploy-network` (a compose service is not isolated by default,
  `isolatedDeployment` false), so the interface sees the requests come from Traefik's address on that network.
- That address is not fixed: Docker gives one when the container joins the network, and Dokploy creates the container
  again when it updates or restarts Traefik.
- Dokploy deploys Traefik 3.8.0 and gives its entry points no `forwardedHeaders` (neither `trustedIPs` nor `insecure`,
  `packages/server/src/setup/traefik-setup.ts`). Traefik then deletes the `X-Forwarded-*` headers and `X-Real-Ip` of
  a client it does not trust, and appends the address it sees to `X-Forwarded-For`
  (`pkg/middlewares/forwardedheaders/forwarded_header.go` and `pkg/proxy/httputil/proxy.go`, at v3.8.3): the server
  receives the client's address alone. The trial `s22` checks it on the test Dokploy: a client that claims an address
  in `X-Forwarded-For` is recorded under its own. Traefik passes the header `Forwarded` (RFC 7239) unchanged, which
  Express never reads.

## Decision

`PITRUS_TRUST_PROXY` trusts only what it names, and the template names the proxy of the platform:
`PITRUS_TRUST_PROXY=dokploy-traefik`.

- The setting is a list, separated by commas, of IP addresses, subnets, the words `loopback`, `linklocal` and
  `uniquelocal` of Express, and host names (`apps/server/src/security/trusted-proxies.ts`).
- A host name is resolved as the server starts, then every 30 seconds, in the background; the decision for a request
  reads the last answer, without waiting. A name that does not resolve trusts nothing until it resolves again, and the
  server warns once at each such change, never with the addresses: it fails closed, every peer then counts as the
  client.
- Empty or absent, the setting trusts the loopback alone, as a proxy on the same machine: no private network by
  default. A setting that is neither an address, a subnet, a word nor a host name refuses the start (ADR 0038), its
  value never echoed.
- Express asks the server for each hop: the address of a client is the last address of the chain that is not trusted.

## Consequences

- A container of `dokploy-network` other than Traefik is a client: it gets its own limits and its own address in the
  audit log, whatever it claims.
- An installation behind another proxy, or Pitrus run outside a template, names that proxy in `PITRUS_TRUST_PROXY`. A
  proxy outside Dokploy (a CDN, a load balancer before Traefik) is not trusted: the audit log then records Traefik's
  view of the client, the CDN's address. Trusting it too means naming its addresses, at the person's choice.
- For the 30 seconds after Traefik is created again with a new address, its requests count as its own: they share one
  limit and log Traefik's address. Nothing is opened by it.
- The server resolves one name every 30 seconds through the system's resolver, Docker's DNS on `dokploy-network`.
- Express's `trust proxy` is a function, not a list: Express no longer reads the setting itself.

## Alternatives considered

- The private networks, as before: what ADR 0004 recorded as a limit.
- Traefik's address on `dokploy-network`, written in the template: it changes when Traefik is created again, and a
  template cannot know it.
- `X-Real-IP` or the last address of `X-Forwarded-For` whatever the peer: any peer could forge them.
- Isolating the template's service (`isolatedDeployment`): Traefik then joins the compose's own network, but a template
  cannot set it, and the address of Traefik there is no more fixed.
- Resolving the name at each request: a DNS lookup on the path of each request, and a request that waits when the DNS
  is slow.

## Amendment of 2026-12-21: a container that takes the proxy's name

The name `dokploy-traefik` is trusted because Docker's DNS on `dokploy-network` answers it with Traefik's address.
Docker lets any container on that network answer to the same name: a compose service can join `dokploy-network`,
which it declares as an external network, and give a container the alias `dokploy-traefik`. Docker's DNS then answers
the name with both addresses, and the server, which resolves every address of a name (`lookup` with `all`), trusts
both. That container may then tell the server any address in `X-Forwarded-For`.

- **What Pitrus assumes.** Whoever may deploy a service on the Dokploy that runs Pitrus is trusted with the platform's
  network. It is Dokploy's own model: a service of `dokploy-network` reaches every other one, the databases Pitrus
  protects included, and may take the name of any of them, Pitrus's own among them. A person who may deploy in Pitrus's
  project can replace its image outright. Pitrus does not defend its address checks against a peer that Dokploy lets
  stand in for its proxy.
- **What bounds the risk.**
  - The forged address is only that of the container's own requests. Traefik still deletes the `X-Forwarded-*`
    headers of every client it does not trust, so the requests of other clients keep their real address.
  - The address opens nothing. It feeds the limits per address and the audit log's address; every route still needs
    a session, a passkey, or a random secret (setup token, recovery code, invitation) that more attempts do not find
    (ADR 0004). The audit log still records the account of each action.
  - The alias is visible: it is written in the compose file of a service of Dokploy, which the organization's
    administrators see, and a member who may not create services in a project cannot add one there.
- **For a stricter installation.** Leave the setting empty, to trust nothing but the loopback: no peer can then tell
  an address, but every request through Traefik counts as one client, which shares one limit (10 attempts a minute on
  the routes that try a secret) and logs Traefik's address. Dokploy's permissions decide who may deploy, and so who
  stands in this assumption.
- **A DNS that does not answer.** Each resolution of a name is given 5 seconds (`TRUSTED_NAME_TIMEOUT`): past them,
  the name counts as not resolving, and trusts nothing until it resolves again. A resolution starts only once the one
  before has ended, so a resolver that hangs never piles them up every 30 seconds.
