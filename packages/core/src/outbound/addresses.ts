// The rule of the outbound addresses (docs/adr/0028-check-every-outbound-address-of-the-server.md): which addresses
// a program of Pitrus may call, given the scheme it calls them with. Pure functions over the text of an address, so
// that the server, when it saves a setting and when it connects, and the browser give the same answer.

/** What an IP address is, as far as the rule cares. */
export type AddressKind =
  "public" | "private" | "loopback" | "link-local" | "metadata" | "unspecified" | "multicast" | "reserved";

/**
 * The metadata services of cloud providers outside the link-local ranges, which answer with the machine's credentials:
 * Alibaba Cloud's in the shared space, AWS's in IPv6 in the unique local range. Both ranges are private otherwise.
 */
const METADATA_IPV4: readonly (readonly number[])[] = [[100, 100, 100, 200]];
const METADATA_IPV6: readonly (readonly number[])[] = [
  [0xfd, 0x00, 0x0e, 0xc2, ...Array<number>(10).fill(0), 0x02, 0x54],
];

/** How the rule is applied. */
export interface OutboundRule {
  /**
   * Whether loopback addresses may be called, like private ones: for development and the tests that run a fake
   * service on the machine only (`PITRUS_ALLOW_LOOPBACK_ADDRESSES`).
   */
  readonly allowLoopback: boolean;
  /**
   * The hosts, names or IP addresses as the host of an address gives them, that may be called over `http:` although
   * public: for development only, where a test platform answers in clear on its public address
   * (`PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS`, docs/adr/0034). Any other host stays refused in clear.
   */
  readonly clearHosts?: readonly string[] | undefined;
}

/** A host as the rule compares it: lower case, without the brackets of IPv6 or the final dot of a name. */
export function outboundHostKey(host: string): string {
  const lower = host.toLowerCase();
  const bare = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  return bare.endsWith(".") ? bare.slice(0, -1) : bare;
}

/** Whether the rule lets this host be called over `http:` on a public address. */
function allowedInClear(rule: OutboundRule, host: string): boolean {
  const key = outboundHostKey(host);
  return (rule.clearHosts ?? []).some((allowed) => outboundHostKey(allowed) === key);
}

/** The rule of a production server. */
export const STRICT_OUTBOUND_RULE: OutboundRule = { allowLoopback: false };

/** The schemes an outbound address may use. */
export type OutboundScheme = "http:" | "https:";

/**
 * Why an address may not be called: not `http:` or `https:`; an address that is never called (`kind` says which);
 * or `http:` to an address that is not private, where what is sent would cross the Internet in clear.
 */
export type OutboundRefusal =
  | { readonly reason: "address-scheme" }
  | { readonly reason: "address-refused"; readonly kind: AddressKind }
  | { readonly reason: "address-in-clear" };

/** A connection refused by the rule, at the address a name resolved to. Says what was refused, never the address. */
export class OutboundAddressRefusedError extends Error {
  readonly refusal: OutboundRefusal;

  constructor(refusal: OutboundRefusal) {
    super(
      refusal.reason === "address-refused"
        ? `The address resolves to an address that Pitrus never calls (${refusal.kind}).`
        : refusal.reason === "address-in-clear"
          ? "The address resolves to a public address, which Pitrus calls over HTTPS only."
          : "The address is not an HTTP or HTTPS address.",
    );
    this.name = "OutboundAddressRefusedError";
    this.refusal = refusal;
  }
}

/** The 4 bytes of an IPv4 address in dotted decimal, or nothing. */
function ipv4Bytes(text: string): number[] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(part) || Number(part) > 255) {
      return undefined;
    }
    bytes.push(Number(part));
  }
  return bytes;
}

/** The 16 bytes of an IPv6 address (RFC 4291, section 2.2), with or without a zone, or nothing. */
function ipv6Bytes(given: string): number[] | undefined {
  const text = given.replace(/%[^%]+$/u, "");
  if (!/^[0-9A-Fa-f:.]+$/u.test(text)) {
    return undefined;
  }
  let tail: number[] = [];
  let head = text;
  const lastColon = text.lastIndexOf(":");
  if (text.includes(".")) {
    const ipv4 = ipv4Bytes(text.slice(lastColon + 1));
    if (ipv4 === undefined || lastColon < 0) {
      return undefined;
    }
    tail = ipv4;
    head = `${text.slice(0, lastColon + 1)}0:0`;
  }
  const halves = head.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const groupsOf = (half: string): number[] | undefined => {
    if (half === "") {
      return [];
    }
    const groups: number[] = [];
    for (const group of half.split(":")) {
      if (!/^[0-9A-Fa-f]{1,4}$/u.test(group)) {
        return undefined;
      }
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };
  const before = groupsOf(halves[0] ?? "");
  const after = halves.length === 2 ? groupsOf(halves[1] ?? "") : [];
  if (before === undefined || after === undefined) {
    return undefined;
  }
  const missing = 8 - before.length - after.length;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && missing !== 0)) {
    return undefined;
  }
  const groups = [...before, ...Array<number>(missing).fill(0), ...after];
  const bytes = groups.flatMap((group) => [group >> 8, group & 0xff]);
  if (tail.length === 4) {
    bytes.splice(12, 4, ...tail);
  }
  return bytes;
}

function startsWith(bytes: readonly number[], prefix: readonly number[], bits: number): boolean {
  for (let bit = 0; bit < bits; bit += 8) {
    const mask = bits - bit >= 8 ? 0xff : (0xff << (8 - (bits - bit))) & 0xff;
    if (((bytes[bit / 8] ?? 0) & mask) !== ((prefix[bit / 8] ?? 0) & mask)) {
      return false;
    }
  }
  return true;
}

function ipv4Kind(bytes: readonly number[]): AddressKind {
  const within = (prefix: readonly number[], bits: number): boolean => startsWith(bytes, prefix, bits);
  if (within([0], 8)) {
    return "unspecified";
  }
  if (within([127], 8)) {
    return "loopback";
  }
  if (within([169, 254], 16)) {
    return "link-local";
  }
  if (METADATA_IPV4.some((address) => within(address, 32))) {
    return "metadata";
  }
  if (within([10], 8) || within([172, 16], 12) || within([192, 168], 16) || within([100, 64], 10)) {
    return "private";
  }
  if (within([224], 4)) {
    return "multicast";
  }
  if (within([240], 4)) {
    return "reserved";
  }
  return "public";
}

function ipv6Kind(bytes: readonly number[]): AddressKind {
  const within = (prefix: readonly number[], bits: number): boolean => startsWith(bytes, prefix, bits);
  const zeros = Array<number>(10).fill(0);
  if (bytes.every((byte) => byte === 0)) {
    return "unspecified";
  }
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) {
    return "loopback";
  }
  // An IPv4 address carried in an IPv6 one is classified as itself: mapped, compatible, NAT64 and 6to4.
  if (within([...zeros, 0xff, 0xff], 96) || within([...zeros, 0, 0], 96)) {
    return ipv4Kind(bytes.slice(12));
  }
  if (within([0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0], 96)) {
    return ipv4Kind(bytes.slice(12));
  }
  if (within([0x20, 0x02], 16)) {
    return ipv4Kind(bytes.slice(2, 6));
  }
  if (within([0xfe, 0x80], 10)) {
    return "link-local";
  }
  if (METADATA_IPV6.some((address) => within(address, 128))) {
    return "metadata";
  }
  // Site-local addresses, deprecated (RFC 3879): nothing should be reached there.
  if (within([0xfe, 0xc0], 10)) {
    return "reserved";
  }
  if (within([0xfc], 7)) {
    return "private";
  }
  if (within([0xff], 8)) {
    return "multicast";
  }
  return "public";
}

/**
 * What an IP address is, IPv4 in dotted decimal or IPv6 (with or without brackets and zone), or nothing if the text
 * is not an IP address but a name.
 */
export function addressKind(address: string): AddressKind | undefined {
  const text = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  const ipv4 = ipv4Bytes(text);
  if (ipv4 !== undefined) {
    return ipv4Kind(ipv4);
  }
  const ipv6 = text.includes(":") ? ipv6Bytes(text) : undefined;
  return ipv6 === undefined ? undefined : ipv6Kind(ipv6);
}

/**
 * Why an IP address may not be called with this scheme, or nothing if it may. `host` is the host of the address
 * called, the name that resolved to it or the address itself: the rule may let it be called in clear.
 */
export function resolvedAddressRefusal(
  address: string,
  scheme: OutboundScheme,
  rule: OutboundRule,
  host: string = address,
): OutboundRefusal | undefined {
  const kind = addressKind(address);
  if (kind === undefined) {
    // Not an address: a resolver that answers with something else is answering wrong.
    return { reason: "address-refused", kind: "reserved" };
  }
  if (kind === "loopback" && rule.allowLoopback) {
    return undefined;
  }
  if (kind !== "public" && kind !== "private") {
    return { reason: "address-refused", kind };
  }
  if (scheme === "http:" && kind !== "private" && !allowedInClear(rule, host)) {
    return { reason: "address-in-clear" };
  }
  return undefined;
}

/**
 * Why an address may not be called, as far as its text tells: its scheme, and its host when the host is an IP
 * address. A name passes here; what it resolves to is checked when it is resolved ({@link guardLookup}).
 */
export function outboundAddressRefusal(address: string | URL, rule: OutboundRule): OutboundRefusal | undefined {
  let url: URL;
  try {
    url = typeof address === "string" ? new URL(address) : address;
  } catch {
    return { reason: "address-scheme" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { reason: "address-scheme" };
  }
  return addressKind(url.hostname) === undefined ? undefined : resolvedAddressRefusal(url.hostname, url.protocol, rule);
}

/** One address a name resolves to, as `dns.lookup` of Node.js gives it. */
export interface LookupAddress {
  address: string;
  family: number;
}

/** The callback of `dns.lookup` of Node.js: one address, or all of them when its options ask for all. */
export type LookupCallback = (error: Error | null, address: string | LookupAddress[], family?: number) => void;

/** The shape of `dns.lookup` of Node.js, as `net.connect`, undici and `http.Agent` call it. */
export type LookupFunction = (hostname: string, options: object, callback: LookupCallback) => void;

/**
 * Wraps a resolver (Node's `dns.lookup`) so that a connection opened with it fails with an
 * {@link OutboundAddressRefusedError} when any address the name resolves to is refused for this scheme: an allowed
 * name cannot be made to resolve elsewhere after it was saved. `net.connect` calls it for names only: check a literal
 * address before with {@link outboundAddressRefusal}.
 */
export function guardLookup(lookup: LookupFunction, scheme: OutboundScheme, rule: OutboundRule): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, options, (error, address, family) => {
      if (error !== null) {
        callback(error, address, family);
        return;
      }
      const addresses = typeof address === "string" ? [address] : address.map((one) => one.address);
      for (const one of addresses) {
        const refusal = resolvedAddressRefusal(one, scheme, rule, hostname);
        if (refusal !== undefined) {
          callback(new OutboundAddressRefusedError(refusal), typeof address === "string" ? "" : []);
          return;
        }
      }
      callback(null, address, family);
    });
  };
}
