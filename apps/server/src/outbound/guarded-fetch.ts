// The `fetch` of the server's own calls out (docs/adr/0028): the alerts of the monitoring. The S3 adapter and the
// Dokploy client guard their own connections the same way.
import { lookup } from "node:dns";

import { guardLookup, OutboundAddressRefusedError, outboundAddressRefusal, type OutboundRule } from "@pitrus/core";
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";

/**
 * A `fetch` that connects only where the rule allows: the address as written, then each address its name resolves
 * to, at every connection, against a name that resolves elsewhere later.
 *
 * @throws {OutboundAddressRefusedError} If the address itself is refused as written.
 */
export function guardedFetch(address: string, rule: OutboundRule): typeof fetch {
  const url = new URL(address);
  const refusal = outboundAddressRefusal(url, rule);
  if (refusal !== undefined) {
    throw new OutboundAddressRefusedError(refusal);
  }
  const scheme = url.protocol === "http:" ? "http:" : "https:";
  const dispatcher = new Agent({ connect: { lookup: guardLookup(lookup, scheme, rule) } });
  return ((target: string | URL, init?: RequestInit) =>
    undiciFetch(target, { ...(init as unknown as UndiciRequestInit), dispatcher })) as unknown as typeof fetch;
}
