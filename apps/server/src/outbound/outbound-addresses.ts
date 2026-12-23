// The check of the addresses the server calls, or saves for an agent, when a setting is saved
// (docs/adr/0028-check-every-outbound-address-of-the-server.md). The connections themselves are checked by the
// clients, through the guarded resolver of the core.
import { lookup } from "node:dns/promises";

import { Inject, Injectable } from "@nestjs/common";
import {
  addressKind,
  type OutboundRefusal,
  type OutboundRule,
  outboundAddressRefusal,
  resolvedAddressRefusal,
} from "@pitrus/core";

import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import { ApiError } from "../security/api-error.js";

/** Resolves a name to all its addresses, as `dns.lookup` does; injected for the tests. */
export type Resolver = (hostname: string) => Promise<readonly string[]>;

export const RESOLVER = Symbol("Resolver");

/** How long a name is given to resolve when a setting is saved, before it is kept unresolved. */
const RESOLUTION_TIMEOUT_MS = 5_000;

/** Resolves with the system's resolver, as the connections will. */
export const systemResolver: Resolver = async (hostname) =>
  (await lookup(hostname, { all: true, order: "verbatim" })).map((one) => one.address);

function refusalError(refusal: OutboundRefusal): ApiError {
  return new ApiError(refusal.reason === "address-in-clear" ? "outbound_address_in_clear" : "outbound_address_refused");
}

@Injectable()
export class OutboundAddresses {
  /** The rule every client of the server follows. */
  readonly rule: OutboundRule;

  constructor(
    @Inject(CONFIG) config: Config,
    @Inject(RESOLVER) private readonly resolve: Resolver,
  ) {
    this.rule = { allowLoopback: config.allowLoopbackAddresses, clearHosts: config.clearOutboundHosts };
  }

  /**
   * Checks an address before it is saved: its text, then each address its name resolves to now. A name that does not
   * resolve from the server is kept, since it may resolve only where it is used: the connection checks it again.
   *
   * @throws {ApiError} `outbound_address_refused` or `outbound_address_in_clear`.
   */
  async check(address: string): Promise<void> {
    const url = new URL(address);
    const refusal = outboundAddressRefusal(url, this.rule);
    if (refusal !== undefined) {
      throw refusalError(refusal);
    }
    // A name under .invalid never resolves (RFC 6761), and the end-to-end tests save such names.
    if (addressKind(url.hostname) !== undefined || /(?:^|\.)invalid\.?$/u.test(url.hostname)) {
      return;
    }
    const scheme = url.protocol === "http:" ? "http:" : "https:";
    for (const one of await this.resolveWithin(url.hostname)) {
      const found = resolvedAddressRefusal(one, scheme, this.rule, url.hostname);
      if (found !== undefined) {
        throw refusalError(found);
      }
    }
  }

  private async resolveWithin(hostname: string): Promise<readonly string[]> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<readonly string[]>((done) => {
      timer = setTimeout(() => {
        done([]);
      }, RESOLUTION_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.resolve(hostname).catch(() => []), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
