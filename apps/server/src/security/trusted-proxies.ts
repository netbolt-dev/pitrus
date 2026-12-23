// The proxies whose `X-Forwarded-For` tells the address of a client (PITRUS_TRUST_PROXY, docs/adr/0039): the address
// a request comes from is that of the client, unless it is a trusted proxy's. Only the platform's proxy should be one:
// any other peer that is trusted writes the address it likes into the audit log and gets round the limits per address.
//
// The setting lists, separated by commas: IP addresses, subnets (`10.0.0.0/8`), the words `loopback`, `linklocal` and
// `uniquelocal` of Express, and host names. A host name is the proxy's name on the network it shares with the server,
// such as `dokploy-traefik`: its address changes when the proxy is created again, so names are resolved as the server
// starts and every 30 seconds. A name that does not resolve, or not within 5 seconds, trusts nothing until it does
// again; a resolution starts only once the one before has ended, so a resolver that hangs never piles them up.
import { BlockList, isIP } from "node:net";

/** The words of Express, as `proxy-addr` defines them. */
const PRESETS = {
  loopback: ["127.0.0.0/8", "::1/128"],
  linklocal: ["169.254.0.0/16", "fe80::/10"],
  uniquelocal: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"],
} as const satisfies Record<string, readonly string[]>;

/** How often the names are resolved again. */
export const TRUSTED_NAMES_EVERY = 30_000;

/** How long a name is given to resolve: past it, it counts as not resolving. Well under TRUSTED_NAMES_EVERY. */
export const TRUSTED_NAME_TIMEOUT = 5_000;

/** The resolver's answer, or a failure once `ms` have passed without one. */
async function within<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("The name did not resolve in time."));
    }, ms);
    timer.unref();
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The setting, read: the addresses and subnets it names, and the host names to resolve. */
export interface TrustedProxySetting {
  readonly subnets: readonly string[];
  readonly names: readonly string[];
}

/** A setting that is not a list of addresses, subnets, words and names. */
export class TrustProxyError extends Error {
  override readonly name = "TrustProxyError";
}

/** A host name: labels of letters, digits and hyphens, separated by dots. */
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u;

/** Whether a text is a subnet: an IP address and a prefix length that fits it. */
function isSubnet(text: string): boolean {
  const [address, length, ...rest] = text.split("/");
  if (address === undefined || length === undefined || rest.length > 0 || !/^\d{1,3}$/u.test(length)) return false;
  const family = isIP(address);
  return family !== 0 && Number(length) <= (family === 4 ? 32 : 128);
}

/** Reads PITRUS_TRUST_PROXY; an empty setting trusts the loopback only, as a proxy on the same machine. */
export function parseTrustProxy(text: string): TrustedProxySetting {
  const subnets: string[] = [];
  const names: string[] = [];
  const entries = text
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "");
  for (const entry of entries.length === 0 ? ["loopback"] : entries) {
    if (Object.hasOwn(PRESETS, entry)) {
      subnets.push(...PRESETS[entry as keyof typeof PRESETS]);
    } else if (isIP(entry) !== 0) {
      subnets.push(`${entry}/${isIP(entry) === 4 ? "32" : "128"}`);
    } else if (isSubnet(entry)) {
      subnets.push(entry);
    } else if (HOST_NAME.test(entry) && !/^[\d.]+$/u.test(entry)) {
      names.push(entry);
    } else {
      throw new TrustProxyError(
        "PITRUS_TRUST_PROXY lists the proxies in front of the server, separated by commas: IP addresses, subnets " +
          "such as 10.0.0.0/8, the words loopback, linklocal or uniquelocal, or host names such as dokploy-traefik.",
      );
    }
  }
  return { subnets, names };
}

/** An IPv4 address that IPv6 carries (`::ffff:10.0.0.2`) is that IPv4 address. */
function plain(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(address);
  return mapped?.[1] ?? address;
}

function blockOf(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const subnet of subnets) {
    const [address = "", length = ""] = subnet.split("/");
    list.addSubnet(address, Number(length), isIP(address) === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

/** Resolves a name to its addresses; the system's resolver in the server. */
export type NameResolver = (name: string) => Promise<readonly string[]>;

/** What the server trusts, the names resolved again as time goes. */
export class TrustedProxies {
  readonly #fixed: BlockList;
  readonly #names: readonly string[];
  readonly #resolve: NameResolver;
  readonly #warn: (message: string) => void;
  /** The addresses of each name, as last resolved; none for a name that did not resolve. */
  readonly #resolved = new Map<string, ReadonlySet<string>>();
  #timer: NodeJS.Timeout | undefined;
  /** The resolution under way, which a call to `refresh` meanwhile waits for instead of starting another. */
  #refreshing: Promise<void> | undefined;

  constructor(setting: TrustedProxySetting, resolve: NameResolver, warn: (message: string) => void) {
    this.#fixed = blockOf(setting.subnets);
    this.#names = setting.names;
    this.#resolve = resolve;
    this.#warn = warn;
  }

  /** Whether the peer at this address may tell the address of a client. Synchronous: Express asks for each hop. */
  trusts(address: string): boolean {
    const peer = plain(address);
    const family = isIP(peer);
    if (family === 0) return false;
    if (this.#fixed.check(peer, family === 4 ? "ipv4" : "ipv6")) return true;
    for (const addresses of this.#resolved.values()) {
      if (addresses.has(peer)) return true;
    }
    return false;
  }

  /**
   * Resolves every name again, each within TRUSTED_NAME_TIMEOUT. A name that fails trusts nothing, and says so once
   * until it resolves again. While a resolution is under way, it is the one this call waits for.
   */
  refresh(): Promise<void> {
    this.#refreshing ??= this.#resolveAll().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #resolveAll(): Promise<void> {
    await Promise.all(
      this.#names.map(async (name) => {
        let addresses: ReadonlySet<string>;
        try {
          const answer = await within(this.#resolve(name), TRUSTED_NAME_TIMEOUT);
          addresses = new Set(answer.map(plain).filter((item) => isIP(item) !== 0));
        } catch {
          addresses = new Set();
        }
        const before = this.#resolved.get(name);
        if (addresses.size === 0 && (before === undefined || before.size > 0)) {
          this.#warn(
            `The trusted proxy ${name} does not resolve: the address of a client is the address of its peer until ` +
              "it does.",
          );
        }
        this.#resolved.set(name, addresses);
      }),
    );
  }

  /** Resolves the names now, then every 30 seconds, without keeping the process alive. */
  async start(): Promise<void> {
    if (this.#names.length === 0) return;
    await this.refresh();
    this.#timer = setInterval(() => void this.refresh(), TRUSTED_NAMES_EVERY);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
