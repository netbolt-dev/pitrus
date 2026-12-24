import { inspect } from "node:util";

import { Secret } from "@pitrus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PLATFORM_KEY_LIFETIME, PlatformKeyHolder } from "./platform-key-holder.js";

// The holder against the real time as well as the clock: a key left behind by a closed tab is forgotten by its timer,
// even when no request comes to notice that it expired.

const KEY = "platform-api-key-for-the-tests";

afterEach(() => {
  vi.useRealTimers();
});

describe("the platform key holder", () => {
  it("forgets a key when its lifetime runs out, with no request", () => {
    vi.useFakeTimers();
    const holder = new PlatformKeyHolder({ now: () => new Date(0) });
    holder.hold("session-a", "account", Secret.of(KEY), "sealed");
    vi.advanceTimersByTime(PLATFORM_KEY_LIFETIME - 1);
    expect(holder.use("session-a")?.reveal()).toBe(KEY);
    vi.advanceTimersByTime(1);
    expect(holder.use("session-a")).toBeUndefined();
  });

  it("keeps one key per session, and forgets the keys of an account but the current session's", () => {
    const holder = new PlatformKeyHolder({ now: () => new Date() });
    holder.hold("laptop", "ada", Secret.of(KEY), "disposable");
    holder.hold("phone", "ada", Secret.of(`${KEY}-2`), "disposable");
    holder.hold("other", "grace", Secret.of(`${KEY}-3`), "disposable");
    holder.releaseAccount("ada", "laptop");
    expect(holder.use("laptop")?.reveal()).toBe(KEY);
    expect(holder.use("phone")).toBeUndefined();
    expect(holder.use("other")).toBeDefined();
    holder.onModuleDestroy();
    expect(holder.use("laptop")).toBeUndefined();
    expect(holder.use("other")).toBeUndefined();
  });

  it("gives the key to the session that replaces another, for the time it had left", () => {
    vi.useFakeTimers();
    const holder = new PlatformKeyHolder({ now: () => new Date() });
    holder.hold("before", "ada", Secret.of(KEY), "disposable");
    vi.advanceTimersByTime(PLATFORM_KEY_LIFETIME / 3);
    holder.move("before", "after");
    expect(holder.use("before")).toBeUndefined();
    vi.advanceTimersByTime((PLATFORM_KEY_LIFETIME * 2) / 3 - 1);
    expect(holder.use("after")?.reveal()).toBe(KEY);
    vi.advanceTimersByTime(1);
    expect(holder.use("after")).toBeUndefined();
  });

  it("never shows the key it holds", () => {
    const holder = new PlatformKeyHolder({ now: () => new Date() });
    holder.hold("laptop", "ada", Secret.of(KEY), "sealed");
    expect(inspect(holder, { depth: 10 })).not.toContain(KEY);
    expect(JSON.stringify(holder.status("laptop"))).not.toContain(KEY);
    holder.releaseAll();
  });
});
