import { describe, expect, it, vi } from "vitest";

import { parseTrustProxy, TrustedProxies, TrustProxyError } from "./trusted-proxies.js";

const quiet = (): void => undefined;

describe("parseTrustProxy", () => {
  it("trusts the loopback only when the setting is empty", () => {
    expect(parseTrustProxy("")).toEqual({ subnets: ["127.0.0.0/8", "::1/128"], names: [] });
    expect(parseTrustProxy(" , ")).toEqual({ subnets: ["127.0.0.0/8", "::1/128"], names: [] });
  });

  it("reads addresses, subnets, the words of Express and host names", () => {
    expect(
      parseTrustProxy("10.0.1.2, fd00::1, 172.18.0.0/16, uniquelocal, Dokploy-Traefik, proxy.example.com"),
    ).toEqual({
      subnets: [
        "10.0.1.2/32",
        "fd00::1/128",
        "172.18.0.0/16",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "fc00::/7",
      ],
      names: ["dokploy-traefik", "proxy.example.com"],
    });
  });

  it("refuses what is neither, without repeating it", () => {
    for (const text of ["10.0.0.0/33", "*", "proxy:80", "http://proxy", "-proxy", "1.2.3", "a b", "fe80::/129"]) {
      let error: unknown;
      try {
        parseTrustProxy(text);
      } catch (thrown) {
        error = thrown;
      }
      expect(error, text).toBeInstanceOf(TrustProxyError);
      expect((error as Error).message).not.toContain(text);
    }
  });
});

describe("TrustedProxies", () => {
  it("trusts the addresses and subnets it names, an IPv4 address carried by IPv6 too, and no other peer", () => {
    const proxies = new TrustedProxies(parseTrustProxy("10.0.1.2, 172.18.0.0/16"), () => Promise.resolve([]), quiet);
    expect(proxies.trusts("10.0.1.2")).toBe(true);
    expect(proxies.trusts("::ffff:10.0.1.2")).toBe(true);
    expect(proxies.trusts("172.18.200.3")).toBe(true);
    expect(proxies.trusts("10.0.1.3")).toBe(false);
    expect(proxies.trusts("127.0.0.1")).toBe(false);
    expect(proxies.trusts("not an address")).toBe(false);
  });

  it("trusts the addresses a name resolves to, and follows them when they change", async () => {
    let answer: readonly string[] = ["10.0.1.7"];
    const resolve = vi.fn((name: string) =>
      name === "dokploy-traefik" ? Promise.resolve(answer) : Promise.reject(new Error("ENOTFOUND")),
    );
    const proxies = new TrustedProxies(parseTrustProxy("dokploy-traefik"), resolve, quiet);
    expect(proxies.trusts("10.0.1.7")).toBe(false);
    await proxies.refresh();
    expect(proxies.trusts("10.0.1.7")).toBe(true);
    // The proxy is created again, with another address: the old one is no longer a proxy.
    answer = ["10.0.1.9"];
    await proxies.refresh();
    expect(proxies.trusts("10.0.1.7")).toBe(false);
    expect(proxies.trusts("10.0.1.9")).toBe(true);
    expect(resolve).toHaveBeenCalledWith("dokploy-traefik");
  });

  it("trusts nothing for a name that no longer resolves, and says so once", async () => {
    let fails = false;
    const warn = vi.fn();
    const proxies = new TrustedProxies(
      parseTrustProxy("dokploy-traefik"),
      () => (fails ? Promise.reject(new Error("ENOTFOUND")) : Promise.resolve(["10.0.1.7"])),
      warn,
    );
    await proxies.refresh();
    fails = true;
    await proxies.refresh();
    await proxies.refresh();
    expect(proxies.trusts("10.0.1.7")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("dokploy-traefik");
  });

  it("resolves its names again every 30 seconds once started, until stopped", async () => {
    vi.useFakeTimers();
    try {
      const resolve = vi.fn(() => Promise.resolve(["10.0.1.7"]));
      const proxies = new TrustedProxies(parseTrustProxy("dokploy-traefik"), resolve, quiet);
      await proxies.start();
      expect(resolve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(resolve).toHaveBeenCalledTimes(2);
      proxies.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(resolve).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs one resolution at a time, and gives up on a name that does not answer in 5 seconds", async () => {
    vi.useFakeTimers();
    try {
      // A DNS that does not answer: each call hangs until the test lets it go.
      const pending: ((addresses: readonly string[]) => void)[] = [];
      const resolve = vi.fn(
        () =>
          new Promise<readonly string[]>((answer) => {
            pending.push(answer);
          }),
      );
      const warn = vi.fn();
      const proxies = new TrustedProxies(parseTrustProxy("dokploy-traefik"), resolve, warn);
      const first = proxies.refresh();
      const second = proxies.refresh();
      // The timer of the background fires meanwhile: it starts nothing either.
      const started = proxies.start();
      expect(resolve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(resolve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all([first, second, started]);
      expect(proxies.trusts("10.0.1.7")).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      // A late answer of the resolution given up changes nothing.
      pending[0]?.(["10.0.1.7"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(proxies.trusts("10.0.1.7")).toBe(false);
      // Once it ended, the next one starts: here it answers, and the name is trusted again.
      resolve.mockImplementation(() => Promise.resolve(["10.0.1.7"]));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(proxies.trusts("10.0.1.7")).toBe(true);
      proxies.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
