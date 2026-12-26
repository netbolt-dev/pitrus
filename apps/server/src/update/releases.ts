// The versions of Pitrus anyone can install (docs/adr/0058): those of the interface's image in its public registry,
// where a version appears once it can be pulled. The server asks without an account, and sends nothing about the
// installation: neither its version, nor its address, nor what it protects.
import type { OutboundRule } from "@pitrus/core";

import { guardedFetch } from "../outbound/guarded-fetch.js";

/** A version of Pitrus, and the image that runs it, pinned by its digest as the catalog template pins it. */
export interface Release {
  readonly version: string;
  readonly image: string;
}

const REGISTRY = "https://ghcr.io";
const NAME = "netbolt-dev/pitrus-server";

/** How long each request may take: nothing waits for the answer but a person who asked for it. */
const TIMEOUT_MS = 10_000;
/** The versions read at most, a thousand a page: far more than there will ever be, so that a loop of pages ends. */
const PAGES = 20;

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
/** The kinds of manifest an image has, those of one built for several processors first. */
const MANIFESTS = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/** The three numbers of a version, or `undefined` for anything else: a trial version is never proposed. */
export function versionNumbers(text: string): readonly [number, number, number] | undefined {
  const match = VERSION.exec(text);
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether a version comes after another; false when either is not a version. */
export function newer(version: string, than: string): boolean {
  const a = versionNumbers(version);
  const b = versionNumbers(than);
  if (a === undefined || b === undefined) return false;
  const at = a.findIndex((number, index) => number !== b[index]);
  return at >= 0 && (a[at] ?? 0) > (b[at] ?? 0);
}

/** The registry answered something else than expected. Its message names the request and the status, nothing more. */
export class RegistryError extends Error {
  override readonly name = "RegistryError";
}

/** The highest version of the interface's image, or `undefined` when the registry has none. */
export async function latestRelease(
  rule: OutboundRule,
  fetcher: typeof fetch = guardedFetch(REGISTRY, rule),
): Promise<Release | undefined> {
  const ask = async (what: string, address: URL, init: RequestInit = {}): Promise<Response> => {
    // No redirect is followed: the registry answers these requests itself.
    const response = await fetcher(address, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new RegistryError(`The registry answered ${String(response.status)} to ${what}.`);
    return response;
  };
  const scope = `repository:${NAME}:pull`;
  const pass = (await (
    await ask("the anonymous token", new URL(`/token?${new URLSearchParams({ scope }).toString()}`, REGISTRY))
  ).json()) as { token?: unknown };
  if (typeof pass.token !== "string") throw new RegistryError("The registry gave no anonymous token.");
  const authorization = `Bearer ${pass.token}`;

  let version: string | undefined;
  let page: URL | undefined = new URL(`/v2/${NAME}/tags/list?n=1000`, REGISTRY);
  for (let read = 0; page !== undefined && read < PAGES; read++) {
    const response = await ask("the versions", page, { headers: { authorization } });
    const { tags } = (await response.json()) as { tags?: unknown };
    if (!Array.isArray(tags)) throw new RegistryError("The registry gave no list of versions.");
    for (const tag of tags as unknown[]) {
      if (typeof tag !== "string" || versionNumbers(tag) === undefined) continue;
      if (version === undefined || newer(tag, version)) version = tag;
    }
    page = nextPage(response.headers.get("link"));
  }
  if (version === undefined) return undefined;

  const manifest = await ask("the image of a version", new URL(`/v2/${NAME}/manifests/${version}`, REGISTRY), {
    method: "HEAD",
    headers: { authorization, accept: MANIFESTS },
  });
  const digest = manifest.headers.get("docker-content-digest") ?? "";
  if (!DIGEST.test(digest)) throw new RegistryError("The registry gave no digest for a version.");
  return { version, image: `${new URL(REGISTRY).host}/${NAME}:${version}@${digest}` };
}

/** The next page of a list, from its `Link` header: on the registry alone, since the token goes with the request. */
function nextPage(link: string | null): URL | undefined {
  const target = /<([^>]+)>\s*;\s*rel="?next"?/u.exec(link ?? "")?.[1];
  if (target === undefined) return undefined;
  const url = new URL(target, REGISTRY);
  return url.origin === REGISTRY ? url : undefined;
}
