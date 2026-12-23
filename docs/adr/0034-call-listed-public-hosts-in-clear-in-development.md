# 0034. Call listed public hosts in clear in development, and warn on every page

- Status: accepted
- Date: 2026-12-20
- Amends: [0028](0028-check-every-outbound-address-of-the-server.md)

## Context

ADR 0028 lets `http:` go only to a private address. The development tools of `apps/live` run a Pitrus server on the
machine of a developer, which drives the test Dokploy through its panel. That panel answers over plain `http:` on its
public address, with no domain and no TLS: the first trial of S17 on it failed at once, the panel's address refused
with `address-in-clear`, and so would the trial of S16. The alternatives were a domain for the test Dokploy, which
does not leave the machine without the maintainer's agreement, or a tunnel to the server, which lives outside Dokploy.

## Decision

- A server setting for development only, `PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS`, lists the hosts, names or IP addresses
  separated by commas, that the server may call over `http:` although they are public. An IPv6 address is written
  between brackets, as in an address (`[2001:db8::7]`). It has no default, and the catalog template never sets it. An entry with a scheme, a port, a path or a wildcard stops the server at start-up.
- The rule of the core (`OutboundRule.clearHosts`) compares the host of the address called, in lower case, without the
  brackets of IPv6 or the final dot of a name. A listed name may resolve to public addresses over `http:`; it is checked
  both when it is saved and when a connection opens, as every address is.
- Only the refusal `address-in-clear` is lifted, and only for the hosts listed: any other host stays refused in clear,
  `https:` is unchanged, and loopback, link-local, the metadata services and the other special addresses stay refused
  even when listed.
- While it is set, the interface warns on every page, in a banner of the frame that names the hosts, and the server
  writes one line to its log at each start, naming the hosts and no secret.
- The tools of `apps/live` set it for the host of `DOKPLOY_URL`, and for that host alone.

## Consequences

- The trials of `apps/live` reach the test Dokploy as a person would on that server, while production keeps the rule
  of ADR 0028 whole.
- A server started with the setting sends the panel's key and the storage's signed requests in clear to the hosts
  listed. The banner on every page and the line at each start make a forgotten setting visible; nothing else stops
  it, so a real installation must never carry it.
- The tests cover the three cases: refused without the setting, accepted for the host listed, another host still
  refused; and the banner of the interface, in English and in French.

## Alternatives considered

- **A domain with TLS for the test Dokploy.** The right fix for a real installation, but a domain does not leave the
  machine without the maintainer's agreement, and the trials would depend on it.
- **A tunnel to the panel, reached on loopback.** It needs an access to the server outside Dokploy, which the project
  refuses, and loopback is already a development setting with a broader reach.
- **A flag that allows every public host in clear.** Simpler, but one forgotten flag would then expose every address
  the server calls; a list names exactly what is exposed.
