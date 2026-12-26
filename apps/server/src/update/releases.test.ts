import { STRICT_OUTBOUND_RULE } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { latestRelease, newer, RegistryError, versionNumbers } from "./releases.js";

const DIGEST = `sha256:${"a".repeat(64)}`;

/** A registry in memory: the pages of its tags, and each request it received. */
function registry(pages: readonly (readonly string[])[], answers: { digest?: string; next?: string } = {}) {
  const requests: { method: string; url: string; authorization: string | null }[] = [];
  const fetcher = ((target: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({
      method: init?.method ?? "GET",
      url: target.href,
      authorization: headers.get("authorization"),
    });
    if (target.pathname === "/token") return Promise.resolve(Response.json({ token: "anonymous" }));
    if (headers.get("authorization") !== "Bearer anonymous")
      return Promise.resolve(new Response(null, { status: 401 }));
    if (target.pathname.endsWith("/tags/list")) {
      const page = Number(target.searchParams.get("last") ?? "0");
      const tags = pages[page];
      if (tags === undefined) return Promise.resolve(new Response(null, { status: 404 }));
      const next = answers.next ?? `${target.pathname}?n=1000&last=${String(page + 1)}`;
      const link: Record<string, string> = page + 1 < pages.length ? { link: `<${next}>; rel="next"` } : {};
      return Promise.resolve(Response.json({ tags }, { headers: link }));
    }
    const tag = target.pathname.split("/").at(-1) ?? "";
    if (!pages.flat().includes(tag)) return Promise.resolve(new Response(null, { status: 404 }));
    return Promise.resolve(new Response(null, { headers: { "docker-content-digest": answers.digest ?? DIGEST } }));
  }) as typeof fetch;
  return { requests, fetcher };
}

describe("a version", () => {
  it("is three numbers, without a trial version nor a short tag", () => {
    expect(versionNumbers("1.12.0")).toEqual([1, 12, 0]);
    for (const other of [
      "1.2",
      "1",
      "latest",
      "v1.2.0",
      "1.2.0-rc.1",
      "01.2.0",
      "1.2.0 ",
      `sha256-${"a".repeat(64)}`,
    ]) {
      expect(versionNumbers(other), other).toBeUndefined();
    }
  });

  it("comes after another by its numbers, not its letters", () => {
    expect(newer("1.10.0", "1.9.9")).toBe(true);
    expect(newer("2.0.0", "1.99.99")).toBe(true);
    expect(newer("1.2.1", "1.2.0")).toBe(true);
    expect(newer("1.2.0", "1.2.0")).toBe(false);
    expect(newer("1.1.9", "1.2.0")).toBe(false);
    expect(newer("latest", "1.2.0")).toBe(false);
  });
});

describe("the newest version", () => {
  it("is the highest of the registry's, whatever their order, pinned by its digest", async () => {
    const { fetcher } = registry([["1.10.0", "1.10", "latest", "2.0.0-rc.1", `sha256-${"b".repeat(64)}.sig`, "1.9.0"]]);
    expect(await latestRelease(STRICT_OUTBOUND_RULE, fetcher)).toEqual({
      version: "1.10.0",
      image: `ghcr.io/netbolt-dev/pitrus-server:1.10.0@${DIGEST}`,
    });
  });

  it("is read through every page, and through no other host than the registry", async () => {
    const paged = registry([["1.0.0"], ["1.3.0"], ["1.2.0"]]);
    expect((await latestRelease(STRICT_OUTBOUND_RULE, paged.fetcher))?.version).toBe("1.3.0");
    const elsewhere = registry([["1.0.0"], ["1.3.0"]], { next: "https://registry.invalid/v2/tags/list?last=1" });
    expect((await latestRelease(STRICT_OUTBOUND_RULE, elsewhere.fetcher))?.version).toBe("1.0.0");
    expect(elsewhere.requests.every(({ url }) => url.startsWith("https://ghcr.io/"))).toBe(true);
  });

  it("is asked for without a word of the installation", async () => {
    const { fetcher, requests } = registry([["1.0.0"]]);
    await latestRelease(STRICT_OUTBOUND_RULE, fetcher);
    expect(requests).toEqual([
      {
        method: "GET",
        url: "https://ghcr.io/token?scope=repository%3Anetbolt-dev%2Fpitrus-server%3Apull",
        authorization: null,
      },
      {
        method: "GET",
        url: "https://ghcr.io/v2/netbolt-dev/pitrus-server/tags/list?n=1000",
        authorization: "Bearer anonymous",
      },
      {
        method: "HEAD",
        url: "https://ghcr.io/v2/netbolt-dev/pitrus-server/manifests/1.0.0",
        authorization: "Bearer anonymous",
      },
    ]);
  });

  it("is none when the registry holds only trial versions", async () => {
    expect(await latestRelease(STRICT_OUTBOUND_RULE, registry([["1.0.0-rc.1"]]).fetcher)).toBeUndefined();
  });

  it("is unknown when the registry answers something else", async () => {
    const wrongDigest = registry([["1.0.0"]], { digest: "sha256:short" });
    await expect(latestRelease(STRICT_OUTBOUND_RULE, wrongDigest.fetcher)).rejects.toThrow(RegistryError);
    await expect(latestRelease(STRICT_OUTBOUND_RULE, registry([]).fetcher)).rejects.toThrow(/404 to the versions/u);
    const down = (() => Promise.resolve(new Response(null, { status: 503 }))) as typeof fetch;
    await expect(latestRelease(STRICT_OUTBOUND_RULE, down)).rejects.toThrow(/503 to the anonymous token/u);
  });
});
