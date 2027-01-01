import { describe, expect, it } from "vitest";

import { ChainBuilder, engine, inMinutes, minute, minutes } from "../backup/chains.test-support.js";
import type { ChainIndex } from "../repository/chain-index.js";
import { indexPartKey } from "../repository/layout.js";
import type { WindowOptions } from "../restore/window.js";
import {
  blockingChains,
  chainsToDelete,
  expiredObjects,
  followRules,
  holdsBackups,
  keptPastAge,
  type LifecycleRule,
  remainingWindow,
  removedByRetention,
  retentionDeletions,
  type RetentionPolicy,
} from "./retention.js";

const NOW = 350;
const options: WindowOptions = { engine, now: minute(NOW) };
const MS = 1 / 60_000;

// The last instant before a minute, which a `changes.end` at that minute proves.
function before(at: number): number {
  return at - MS;
}

// A chain that starts at minute `start`, after `previous`: its full backup taken from `start` to `start + 1`, its log
// one segment of ten positions a minute, from `start` to `until`, each proving its changes up to its last receipt.
// Positions are ten a minute. Closed unless told otherwise.
function chainAt(
  id: string,
  start: number,
  until: number,
  options: { previous?: string; open?: boolean; encryptedWith?: string } = {},
): ChainBuilder {
  const builder = new ChainBuilder(id, options.previous === undefined ? {} : { previous: options.previous })
    .backup(start * 10, start * 10 + 5, start, start + 1)
    .log(
      start * 10,
      until * 10,
      start,
      options.encryptedWith === undefined ? {} : { encryptedWith: options.encryptedWith },
    );
  return options.open === true ? builder : builder.close();
}

// Four chains, one every hundred minutes, each listing its log up to the segment that holds the end of the next
// full backup: chain a restores from minute 1 to 101, b from 101 to 201, c from 201 to 301, d, open, from 301 to 350.
const a = chainAt("a", 0, 101).build();
const b = chainAt("b", 100, 201, { previous: "a" }).build();
const c = chainAt("c", 200, 301, { previous: "b" }).build();
const d = chainAt("d", 300, NOW, { previous: "c", open: true }).build();
const chains = [a, b, c, d];

function deleted(
  given: readonly ChainIndex[],
  keep: number,
  extra: Partial<WindowOptions & { abandoned: boolean }> = {},
): string[] {
  return chainsToDelete(given, minutes(keep), { ...options, ...extra }).map((deletion) => deletion.chain);
}

describe("chainsToDelete", () => {
  it("deletes the oldest chains that no restore within the kept duration needs", () => {
    // Kept: minutes 250 to 350, which chains c and d restore.
    expect(deleted(chains, 100)).toEqual(["a", "b"]);
  });

  it("keeps a chain that alone restores to an instant of the kept duration", () => {
    // Kept from minute 190: only chain b restores minutes 190 to 201.
    expect(deleted(chains, 160)).toEqual(["a"]);
  });

  it("deletes a chain whose instants of the kept duration a newer chain restores", () => {
    // Kept from minute 301, where chain c's window ends and chain d's begins.
    expect(deleted(chains, 49)).toEqual(["a", "b", "c"]);
  });

  it("deletes every chain of an abandoned database once no instant of the kept duration needs it", () => {
    const closed = [a, b, c, chainAt("d", 300, NOW, { previous: "c" }).build()];
    expect(deleted(closed, 10, { abandoned: true })).toEqual(["a", "b", "c"]);
    expect(deleted(closed, 10, { now: minute(NOW + 11), abandoned: true })).toEqual(["a", "b", "c", "d"]);
    // An open chain stays, abandoned or not: the agent still writes it.
    expect(deleted(chains, 10, { now: minute(NOW + 11), abandoned: true })).toEqual(["a", "b", "c"]);
  });

  it("deletes the only chain of an abandoned database once the kept duration is past, never one still written", () => {
    // The common case of a deactivation: one chain, closed when its agent stopped.
    const only = chainAt("a", 0, 101).build();
    expect(deleted([only], 10, { now: minute(120), abandoned: true })).toEqual(["a"]);
    expect(deleted([only], 10, { now: minute(105), abandoned: true })).toEqual([]);
    expect(deleted([only], 10, { now: minute(120) })).toEqual([]);
  });

  it("tells the open chains older than the newest, which stop the deletions", () => {
    const stuck = chainAt("b", 100, 201, { previous: "a", open: true }).build();
    expect(blockingChains([a, stuck, c, d])).toEqual(["b"]);
    expect(deleted([a, stuck, c, d], 0)).toEqual(["a"]);
    expect(blockingChains(chains)).toEqual([]);
  });

  it("never deletes the newest chain", () => {
    expect(deleted(chains, 0)).toEqual(["a", "b", "c"]);
    expect(deleted([d], 0)).toEqual([]);
  });

  it("keeps the newest chain that restores while a newer one restores nothing yet", () => {
    // The agent restarted at minute 1000 and opened chain e, whose full backup is still running.
    const e = new ChainBuilder("e", { previous: "b" }).segment(5000, 5010, 999, 1000).build();
    expect(deleted([a, b, e], 60, { now: minute(1000) })).toEqual(["a"]);
  });

  it("orders the chains by the chain each follows, not by the agent's clock", () => {
    // Chain e follows b, its times a day behind: it is the newest chain, and open.
    const e = new ChainBuilder("e", { previous: "b" })
      .backup(2000, 2005, 200 - 1440, 201 - 1440)
      .log(2000, 2500, 200 - 1440)
      .build();
    expect(deleted([a, b, e], 100)).toEqual(["a", "b"]);
  });

  it("never deletes an open chain, nor the chains after it", () => {
    const openC = chainAt("c", 200, 301, { previous: "b", open: true }).build();
    expect(deleted([a, b, openC, d], 49)).toEqual(["a", "b"]);
  });

  it("does not let a newer chain that cannot be used stand in for an older one", () => {
    const full = d.backups[0]?.object.key ?? "";
    expect(deleted(chains, 49, { unusable: new Set([full]) })).toEqual(["a", "b"]);
  });

  it("never deletes a chain because its own objects are missing", () => {
    const full = c.backups[0]?.object.key ?? "";
    expect(deleted(chains, 100, { unusable: new Set([full]) })).toEqual(["a", "b"]);
  });

  it("keeps a chain whose key encrypts an object a kept chain lists", () => {
    // Chain c lists a segment of its log that was uploaded with chain b's key.
    const dependent = chainAt("c", 200, 301, { previous: "b" })
      .segment(3010, 3020, 301, 302, { encryptedWith: "b", changes: [301, 302] })
      .build();
    expect(deleted([a, b, dependent, d], 100)).toEqual(["a"]);
  });

  it("deletes the whole chain, objects before the index, without what a kept chain lists", () => {
    // Chain b's last segment holds the end of chain c's full backup and was uploaded with c's key: c lists it too.
    const shared = chainAt("b", 100, 200, { previous: "a" })
      .segment(2000, 2010, 200, 201, { encryptedWith: "c", changes: [200, 201] })
      .close()
      .build();
    const [, deletion] = chainsToDelete([a, shared, c, d], minutes(100), options);
    const keys = deletion?.keys ?? [];
    expect(deletion?.chain).toBe("b");
    expect(keys.slice(0, 2)).toEqual([shared.backups[0]?.object.key, shared.backups[0]?.basis?.key]);
    expect(keys).toContain(shared.segments[0]?.object.key);
    expect(keys).not.toContain(shared.segments.at(-1)?.object.key);
    const tail = keys.slice(-shared.parts - 1);
    expect(tail[0]).toBe(shared.sealedKeyObject.key);
    expect(tail.slice(-2)).toEqual([
      indexPartKey(shared.agent, shared.database, shared.chain, 1),
      indexPartKey(shared.agent, shared.database, shared.chain, 0),
    ]);
    expect(keys.filter((key) => key.includes("/index/"))).toHaveLength(shared.parts);
  });

  it("deletes every object of a current segment uploaded in pieces", () => {
    const pieces = chainAt("b", 100, 200, { previous: "a" })
      .segment(2000, 2007, 200, 201, { upload: 4, pieces: 2, changes: [200, 201] })
      .close()
      .build();
    const [, deletion] = chainsToDelete([a, pieces, c, d], minutes(100), options);
    const current = pieces.segments.at(-1);
    expect(deletion?.chain).toBe("b");
    for (const key of [...(current?.pieces ?? []).map((object) => object.key), current?.object.key]) {
      expect(deletion?.keys).toContain(key);
    }
    expect(current?.pieces).toHaveLength(2);
  });
});

describe("retentionDeletions", () => {
  const pitrus = (keep: number): RetentionPolicy => ({ kind: "pitrus", keep: minutes(keep) });
  const rules: RetentionPolicy = { kind: "lifecycle-rules", rules: [{ places: ["backup"], age: minutes(10) }] };
  const of = (established: RetentionPolicy, proposed?: RetentionPolicy) => {
    const result = retentionDeletions(
      chains,
      { established, ...(proposed === undefined ? {} : { proposed }) },
      options,
    );
    return {
      established: result.established.map((deletion) => deletion.chain),
      added: result.added.map((deletion) => deletion.chain),
      lost: result.lostWindow.map(inMinutes),
    };
  };

  it("deletes what the established policy deletes, without a confirmation", () => {
    expect(of(pitrus(100))).toEqual({ established: ["a", "b"], added: [], lost: [] });
  });

  it("deletes nothing by itself when the kept duration is shortened: the more it deletes needs a confirmation", () => {
    expect(of(pitrus(160), pitrus(100))).toEqual({ established: ["a"], added: ["b"], lost: [[101, before(201)]] });
  });

  it("adds nothing when the kept duration grows, nor when nothing is deleted any more", () => {
    expect(of(pitrus(100), pitrus(200))).toEqual({ established: ["a", "b"], added: [], lost: [] });
    expect(of(pitrus(100), { kind: "none" })).toEqual({ established: ["a", "b"], added: [], lost: [] });
  });

  it("asks a confirmation for every chain Pitrus would start deleting after lifecycle rules or nothing", () => {
    expect(of({ kind: "none" }, pitrus(100))).toEqual({ established: [], added: ["a", "b"], lost: [[1, before(201)]] });
  });

  it("shows the window lifecycle rules would lose, to confirm, though the bucket deletes", () => {
    expect(of(pitrus(500), rules)).toEqual({ established: [], added: [], lost: [[1, before(NOW)]] });
    expect(of({ kind: "none" }, rules).lost).toEqual([[1, before(NOW)]]);
  });

  it("deletes nothing itself with lifecycle rules or with nothing deleted", () => {
    expect(of(rules)).toEqual({ established: [], added: [], lost: [] });
    expect(of(rules, { kind: "none" })).toEqual({ established: [], added: [], lost: [] });
  });
});

describe("lifecycle rules", () => {
  const rules: LifecycleRule[] = [
    { places: ["backup", "basis"], age: minutes(150) },
    { places: ["segment", "current-segment"], age: minutes(300) },
  ];

  it("expire the objects of the places they select once older than their age", () => {
    const expired = expiredObjects(chains, rules, minute(NOW));
    expect(expired.has(a.backups[0]?.object.key ?? "")).toBe(true);
    expect(expired.has(c.backups[0]?.object.key ?? "")).toBe(true);
    expect(expired.has(d.backups[0]?.object.key ?? "")).toBe(false);
    expect(expired.has(a.segments[50]?.object.key ?? "")).toBe(true);
    expect(expired.has(a.segments[51]?.object.key ?? "")).toBe(false);
    expect(expired.has(a.sealedKeyObject.key)).toBe(false);
  });

  it("leave the window of the chains whose full backup remains, even with the log after an expired one", () => {
    // The full backups of a, b and c expired; most of their log remains, which restores nothing without them.
    const window = remainingWindow(chains, { kind: "lifecycle-rules", rules }, options);
    expect(window.ranges.map(inMinutes)).toEqual([[301, before(NOW)]]);
  });

  it("take a whole chain with its index or its sealed key", () => {
    const index: LifecycleRule[] = [{ places: ["index"], age: minutes(150) }];
    const window = remainingWindow(chains, { kind: "lifecycle-rules", rules: index }, options);
    expect(window.ranges.map(inMinutes)).toEqual([[301, before(NOW)]]);
    const key: LifecycleRule[] = [{ places: ["sealed-key"], age: minutes(250) }];
    const kept = remainingWindow(chains, { kind: "lifecycle-rules", rules: key }, options);
    expect(kept.ranges.map(inMinutes)).toEqual([[201, before(NOW)]]);
  });

  it("keep the window whole while nothing is old enough", () => {
    const window = remainingWindow(chains, { kind: "lifecycle-rules", rules }, { ...options, now: minute(100) });
    expect(window.ranges.map(inMinutes)).toEqual([[1, 100]]);
  });
});

describe("remainingWindow", () => {
  it("is the whole window when nothing is deleted", () => {
    const window = remainingWindow(chains, { kind: "none" }, options);
    expect(window.ranges.map(inMinutes)).toEqual([[1, before(NOW)]]);
  });

  it("covers at least the kept duration when Pitrus deletes", () => {
    const window = remainingWindow(chains, { kind: "pitrus", keep: minutes(100) }, options);
    expect(window.ranges.map(inMinutes)).toEqual([[201, before(NOW)]]);
  });
});

describe("removedByRetention", () => {
  const full = (chain: ChainIndex) => chain.backups[0]?.object.key ?? "";
  const fulls = chains.map(full);
  const explained = (policy: RetentionPolicy, given: Partial<WindowOptions> = {}, keys = fulls) =>
    [...removedByRetention(keys, chains, policy, { ...options, ...given })].sort();

  it("never explains an absence when nothing is deleted", () => {
    expect(explained({ kind: "none" })).toEqual([]);
  });

  it("explains what the lifecycle rules expired, dated as late as its index allows, and nothing younger", () => {
    const policy: RetentionPolicy = { kind: "lifecycle-rules", rules: [{ places: ["backup"], age: minutes(150) }] };
    // Chain c's full backup started at minute 200 and was listed at minute 201: the bucket may expire it from minute
    // 350, which `expiredObjects` foresees, but it may have been created as late as minute 201 by the storage's clock,
    // give or take an hour: its absence is explained only from minute 411.
    expect(expiredObjects(chains, policy.rules, minute(NOW)).has(full(c))).toBe(true);
    expect(explained(policy, {}, [...fulls, a.segments[0]?.object.key ?? ""])).toEqual([full(a), full(b)].sort());
    expect(explained(policy, { now: minute(411) })).toEqual([full(a), full(b), full(c)].sort());
    expect(explained(policy, { now: minute(410) })).toEqual([full(a), full(b)].sort());
  });

  it("dates an object without the time of its part by the index's last part", () => {
    const policy: RetentionPolicy = { kind: "lifecycle-rules", rules: [{ places: ["backup"], age: minutes(150) }] };
    const [first] = a.backups;
    if (first === undefined) throw new Error("No backup.");
    const { listed: _listed, ...unlisted } = first.object;
    const bare: ChainIndex = { ...a, backups: [{ ...first, object: unlisted }] };
    // Chain a's last part was written at minute 101: from minute 311 on.
    expect([...removedByRetention([full(a)], [bare], policy, { ...options, now: minute(310) })]).toEqual([]);
    expect([...removedByRetention([full(a)], [bare], policy, { ...options, now: minute(311) })]).toEqual([full(a)]);
  });

  it("explains the chains of an abandoned database once the kept duration is past, the newest one included", () => {
    const policy: RetentionPolicy = { kind: "pitrus", keep: minutes(10) };
    const closed = [a, b, c, chainAt("d", 300, NOW, { previous: "c" }).build()];
    const keys = closed.map(full);
    expect([...removedByRetention(keys, closed, policy, { ...options, abandoned: true })].sort()).toEqual(
      [full(a), full(b), full(c)].sort(),
    );
    expect(
      [...removedByRetention(keys, closed, policy, { ...options, now: minute(NOW + 11), abandoned: true })].sort(),
    ).toEqual(keys.sort());
  });

  it("explains every object of a chain Pitrus deletes, its index included, and nothing of a kept chain", () => {
    const policy: RetentionPolicy = { kind: "pitrus", keep: minutes(100) };
    const index = indexPartKey(b.agent, b.database, b.chain, 0);
    expect(explained(policy, {}, [...fulls, index])).toEqual([full(a), full(b), index].sort());
  });

  it("does not explain an object deleted from a chain the kept duration needs, even once found missing", () => {
    const policy: RetentionPolicy = { kind: "pitrus", keep: minutes(100) };
    expect(explained(policy, { unusable: new Set([full(c)]) }, [full(c)])).toEqual([]);
  });

  it("explains the rest of a chain whose deletion was interrupted", () => {
    const policy: RetentionPolicy = { kind: "pitrus", keep: minutes(100) };
    const missing = new Set([full(b), b.segments[0]?.object.key ?? ""]);
    expect(explained(policy, { unusable: missing }, [b.sealedKeyObject.key])).toEqual([b.sealedKeyObject.key]);
  });

  it("explains a whole interrupted deletion in one computation", () => {
    const policy: RetentionPolicy = { kind: "pitrus", keep: minutes(100) };
    const keys = [...a.segments, ...b.segments].map((segment) => segment.object.key);
    expect(removedByRetention(keys, chains, policy, options).size).toBe(new Set(keys).size);
  });
});

describe("a rule limited to a folder", () => {
  const folder = (index: ChainIndex) => `${index.agent}/${index.database}/`;
  const policy = (prefix: string): RetentionPolicy => ({
    kind: "lifecycle-rules",
    rules: [{ places: ["backup"], age: minutes(120), prefix }],
  });

  it("takes from the window of the databases it reaches, and from no other", () => {
    const whole = remainingWindow(chains, { kind: "none" }, options).ranges;
    expect(remainingWindow(chains, policy("another-agent/another-database/"), options).ranges).toEqual(whole);
    expect(remainingWindow(chains, policy(folder(a)), options).ranges).not.toEqual(whole);
  });
});

describe("keptPastAge", () => {
  const rules: LifecycleRule[] = [{ places: ["backup", "basis", "segment", "current-segment"], age: minutes(100) }];
  const now = minute(NOW + 100);

  it("finds the backups and the log still there although they should be gone, never an index or a sealed key", () => {
    const late = keptPastAge(chains, minutes(100), { now, gone: new Set() });
    expect(late).toContain(a.backups[0]?.object.key);
    expect(late).not.toContain(a.sealedKeyObject.key);
    expect(late).not.toContain(indexPartKey(a.agent, a.database, a.chain, 0));
  });

  it("finds nothing once the bucket let them go, nor anything too young", () => {
    const gone = expiredObjects(chains, rules, now);
    expect(keptPastAge(chains, minutes(100), { now, gone })).toEqual([]);
    expect(keptPastAge(chains, minutes(10_000), { now, gone: new Set() })).toEqual([]);
  });
});

describe("holdsBackups", () => {
  it("says whether anything is left of a database but the indexes and the sealed keys", () => {
    const all = new Set(keptPastAge([a], 0, { now: minute(100_000), gone: new Set() }));
    expect(holdsBackups([a], new Set())).toBe(true);
    expect(holdsBackups([a], new Set([...all].slice(1)))).toBe(true);
    expect(holdsBackups([a], all)).toBe(false);
    expect(holdsBackups([], new Set())).toBe(false);
  });
});

describe("followRules", () => {
  const rule = (age: number, prefix?: string): LifecycleRule => ({
    places: ["backup"],
    age: minutes(age),
    ...(prefix === undefined ? {} : { prefix }),
  });

  it("starts from the rules of the first look, and keeps nothing while they stay", () => {
    const first = followRules(undefined, [rule(100)], minute(0));
    expect(first).toEqual({ current: [rule(100)], past: [] });
    expect(followRules(first, [rule(100)], minute(10))).toEqual(first);
  });

  it("keeps a rule replaced by a longer one until the longer one explains as much", () => {
    const first = followRules(undefined, [rule(100)], minute(0));
    const longer = followRules(first, [rule(300)], minute(50));
    expect(longer.past).toEqual([{ ...rule(100), until: minute(50) }]);
    // The rule of 100 minutes explains what was created before minute -50, the one of 300 as much from minute 250.
    expect(followRules(longer, [rule(300)], minute(249)).past).toHaveLength(1);
    expect(followRules(longer, [rule(300)], minute(250)).past).toEqual([]);
  });

  it("forgets at once a rule replaced by a shorter one that selects as much", () => {
    const first = followRules(undefined, [rule(100, "agent/database/")], minute(0));
    expect(followRules(first, [rule(50)], minute(10)).past).toEqual([]);
    expect(followRules(first, [rule(50, "agent/other/")], minute(10)).past).toHaveLength(1);
  });

  it("keeps the rules of a bucket once Pitrus deletes itself, or once they are gone", () => {
    const first = followRules(undefined, [rule(100)], minute(0));
    const gone = followRules(first, [], minute(50));
    expect(gone).toEqual({ current: [], past: [{ ...rule(100), until: minute(50) }] });
    expect(followRules(gone, [], minute(5000)).past).toHaveLength(1);
  });
});
