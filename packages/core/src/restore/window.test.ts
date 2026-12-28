import { describe, expect, it } from "vitest";

import {
  AGENT,
  ChainBuilder,
  DATABASE,
  engine,
  inMinutes,
  LINEAGE,
  minute,
  position,
} from "../backup/chains.test-support.js";
import { type ChainIndex, ChainIndexWriter } from "../repository/chain-index.js";
import { digestOf } from "../repository/digest.js";
import { chainId, databaseId } from "../repository/layout.js";
import { defined, encryption } from "../repository/repository.test-support.js";
import { changeTimes, type Engine, lineage, type LogPosition } from "../seams/engine.js";
import { timeRange } from "../seams/values.js";
import { SigningKey } from "../trust/signing-keys.js";
import { FakeEngine } from "../testing/fake-engine.js";
import { restoreSource, restoreWindow, type WindowOptions } from "./window.js";

const options: WindowOptions = { engine, now: minute(1000) };
const MS = 1 / 60_000;

// The last instant before a minute, which a `changes.end` at that minute proves.
function before(at: number): number {
  return at - MS;
}

function windowOf(chains: readonly ChainIndex[], given: Partial<WindowOptions> = {}): [number, number][] {
  return restoreWindow(chains, { ...options, ...given }).ranges.map(inMinutes);
}

// A chain whose full backup runs from position 0 to 5, taken from minute 0 to 2, and whose log, ten segments of ten
// positions, is received one segment a minute from minute 0 to 10.
function simple(id = "a", log: { changes?: boolean } = {}): ChainBuilder {
  return new ChainBuilder(id).backup(0, 5, 0, 2).log(0, 100, 0, log);
}

// An engine whose positions continue across lineages, so that only the window's own rule keeps two lineages apart.
function lineageBlind(): Engine {
  const count = (position: LogPosition) => Number(position.slice(position.lastIndexOf("/") + 1));
  const overrides: Partial<Engine> = {
    compare: (a: LogPosition, b: LogPosition) => count(a) - count(b),
    continues: (end: LogPosition, start: LogPosition) => count(end) === count(start),
  };
  return new Proxy(engine, {
    get(target, property, receiver) {
      if (property === "compare" || property === "continues") {
        return overrides[property];
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

// Every instant the window offers is restored: each range's ends, and each whole minute between them.
function expectEveryOfferedInstantRestores(chains: readonly ChainIndex[], given: Partial<WindowOptions> = {}): void {
  const reading = { ...options, ...given };
  const window = restoreWindow(chains, reading);
  expect(window.ranges.length).toBeGreaterThan(0);
  for (const range of window.ranges) {
    const instants = [range.start.getTime(), range.end.getTime()];
    for (let at = Math.ceil(range.start.getTime() / 60_000) * 60_000; at < range.end.getTime(); at += 60_000) {
      instants.push(at);
    }
    for (const at of instants) {
      expect({ at: new Date(at), restored: restoreSource(chains, new Date(at), reading) !== undefined }).toEqual({
        at: new Date(at),
        restored: true,
      });
    }
  }
}

describe("restoreWindow", () => {
  it("runs from the end of the full backup to the changes.end of the latest segment", () => {
    expect(windowOf([simple().build()])).toEqual([[2, before(10)]]);
  });

  it("proves nothing from times of receipt alone", () => {
    expect(windowOf([simple("a", { changes: false }).build()])).toEqual([]);
  });

  it("does not reach the time the agent received the log it caught up after a stop", () => {
    // The agent stopped from minute 10 to 120; the log it then caught up was written before minute 20.
    const chain = simple()
      .segment(100, 110, 120, 120.5, { changes: [10, 15] })
      .segment(110, 120, 120.5, 121, { changes: [15, 20] })
      .build();
    expect(windowOf([chain])).toEqual([[2, before(20)]]);
  });

  it("stops at the last segment that proves its changes", () => {
    const chain = new ChainBuilder("a")
      .backup(0, 5, 0, 2)
      .segment(0, 10, 0, 4, { changes: [0, 4] })
      .segment(10, 20, 4, 10)
      .build();
    expect(windowOf([chain])).toEqual([[2, before(4)]]);
  });

  it("extends to the last upload of the current segment", () => {
    const chain = simple()
      .segment(100, 104, 10, 15, { upload: 3, changes: [10, 15] })
      .build();
    expect(windowOf([chain])).toEqual([[2, before(15)]]);
  });

  it("never goes back when the current segment is given again without change times, as after a restart", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(
      { agent: AGENT, database: DATABASE, chain: chainId("a") },
      {
        engine: { name: engine.name, version: "1" },
        lineage: lineage(LINEAGE),
        chainKey: (await encryption.generateKeyPair()).publicKey,
        sealedKey: { size: 100, digest: digestOf(new Uint8Array([1])) },
        databaseName: "orders",
        platform: { name: "a-platform", id: "opaque-id" },
      },
      key,
    );
    const facts = { size: 1000, digest: digestOf(new Uint8Array([2])), encryptedWith: chainId("a") };
    const upload = (number: number, end: number, changes?: readonly [number, number]) =>
      ({
        place: "current-segment",
        name: "seg-000000",
        upload: number,
        start: position(0),
        end: position(end),
        received: timeRange(minute(0), minute(10 + number)),
        ...(changes === undefined ? {} : { changes: changeTimes(minute(changes[1]), minute(changes[0])) }),
        ...facts,
      }) as const;
    writer.write(
      [
        {
          place: "backup",
          number: 0,
          kind: "full",
          form: "physical",
          start: position(0),
          end: position(5),
          times: timeRange(minute(0), minute(2)),
          ...facts,
        },
        upload(0, 8, [0, 9]),
      ],
      minute(10),
    );
    const proven = windowOf([defined(writer.index)]);
    expect(proven).toEqual([[2, before(9)]]);
    writer.write([upload(1, 9)], minute(11));
    expect(windowOf([defined(writer.index)])).toEqual(proven);
    writer.write([upload(2, 10, [0, 7])], minute(12));
    expect(windowOf([defined(writer.index)])).toEqual(proven);
    writer.write([upload(3, 10, [0, 12])], minute(13));
    expect(windowOf([defined(writer.index)])).toEqual([[2, before(12)]]);
  });

  it("never reaches past the current time, even with the database's clock ahead", () => {
    expect(windowOf([simple().build()], { now: minute(5) })).toEqual([[2, 5]]);
    expect(windowOf([simple().build()], { now: minute(1) })).toEqual([]);
  });

  it("is empty while the log does not yet reach the end of the full backup", () => {
    const chain = new ChainBuilder("a").backup(0, 15, 0, 2).segment(0, 10, 0, 1).build();
    expect(windowOf([chain])).toEqual([]);
  });

  it("is empty for a chain without a full backup", () => {
    expect(windowOf([new ChainBuilder("a").log(0, 50, 0).build()])).toEqual([]);
  });

  describe("gaps", () => {
    // Chain a: full backup at minutes 0 to 2. Chain b: full backup from position 70, at minutes 7 to 8.
    function withNext(a: ChainBuilder): ChainIndex[] {
      return [a.build(), new ChainBuilder("b", { previous: "a" }).backup(70, 75, 7, 8).log(70, 150, 7).build()];
    }

    it("cuts the window at a missing segment until the next full backup", () => {
      const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 40, 0).log(50, 80, 5);
      expect(windowOf(withNext(a))).toEqual([
        [2, before(4)],
        [8, before(15)],
      ]);
    });

    it("cuts it at a segment that does not continue the one before, as when the database dropped its log", () => {
      const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 40, 0).log(45, 80, 5);
      expect(windowOf(withNext(a))).toEqual([
        [2, before(4)],
        [8, before(15)],
      ]);
    });

    it("cuts it at a segment the verification refused", () => {
      const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 80, 0).build();
      const refused = a.segments[4]?.object.key ?? "";
      expect(
        windowOf(withNext(new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 80, 0)), { unusable: new Set([refused]) }),
      ).toEqual([
        [2, before(4)],
        [8, before(15)],
      ]);
    });

    it("reaches the current segment uploaded in pieces only while each of its objects can be used", () => {
      const pieces = () =>
        new ChainBuilder("a")
          .backup(0, 5, 0, 2)
          .log(0, 40, 0)
          .segment(40, 47, 4, 7, { upload: 5, pieces: 2, changes: [4, 7] });
      const chain = pieces().build();
      expect(windowOf([chain])).toEqual([[2, before(7)]]);
      const piece = chain.segments.at(-1)?.pieces?.[1]?.key ?? "";
      expect(windowOf([pieces().build()], { unusable: new Set([piece]) })).toEqual([[2, before(4)]]);
    });

    it("does not resume at an incremental backup of the same chain", () => {
      const a = new ChainBuilder("a").backup(0, 5, 0, 2).backup(50, 55, 5, 6).log(0, 40, 0).log(50, 80, 5);
      expect(windowOf([a.build()])).toEqual([[2, before(4)]]);
    });

    it("ignores a gap before the full backup starts", () => {
      const a = new ChainBuilder("a").backup(20, 25, 2, 3).log(0, 10, 0).log(20, 60, 2);
      expect(windowOf([a.build()])).toEqual([[3, before(6)]]);
    });
  });

  it("gives nothing for a chain whose full backup cannot be used, even with incremental backups", () => {
    const chain = simple().backup(50, 55, 5, 6).build();
    const full = chain.backups[0]?.object.key ?? "";
    expect(windowOf([chain], { unusable: new Set([full]) })).toEqual([]);
  });

  it("gives nothing for a chain whose sealed key does not open, nor for the log its key encrypts", () => {
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).log(60, 100, 6, { encryptedWith: "b" });
    const b = new ChainBuilder("b").backup(60, 65, 6, 7).log(60, 100, 6);
    const chains = [a.build(), b.build()];
    expect(windowOf(chains)).toEqual([[2, before(10)]]);
    const sealed = chains[1]?.sealedKeyObject.key ?? "";
    expect(windowOf(chains, { unusable: new Set([sealed]) })).toEqual([[2, before(6)]]);
  });

  it("gives nothing for a chain of an engine or a version it does not read", () => {
    expect(windowOf([new ChainBuilder("a", { version: "9" }).backup(0, 5, 0, 2).log(0, 50, 0).build()])).toEqual([]);
    const other = new FakeEngine({ name: "other", versions: ["1"] });
    expect(windowOf([simple().build()], { engine: other })).toEqual([]);
  });

  it("joins the chains across a change of chain", () => {
    // Chain b starts at minute 6; chain a lists its log up to the segment that holds the end of b's full backup.
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).log(60, 70, 6, { encryptedWith: "b" });
    const b = new ChainBuilder("b", { previous: "a" }).backup(60, 65, 6, 7).log(60, 150, 6);
    const window = restoreWindow([a.build(), b.build()], options);
    expect(window.ranges.map(inMinutes)).toEqual([[2, before(15)]]);
    expect(window.chains.map((chain) => [chain.chain, inMinutes(chain.range)])).toEqual([
      ["a", [2, before(7)]],
      ["b", [7, before(15)]],
    ]);
  });

  it("leaves no false gap when the next chain alone lists the log around the change of chain", () => {
    // Chain a's index stops at minute 6; the segment that reaches the end of b's full backup is in b's index only.
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0);
    const b = new ChainBuilder("b", { previous: "a" }).backup(60, 65, 6, 7).log(60, 150, 6);
    const window = restoreWindow([a.build(), b.build()], options);
    expect(window.ranges.map(inMinutes)).toEqual([[2, before(15)]]);
    expect(window.chains.map((chain) => [chain.chain, inMinutes(chain.range)])).toEqual([
      ["a", [2, before(7)]],
      ["b", [7, before(15)]],
    ]);
    const source = restoreSource([a.build(), b.build()], minute(6.5), options);
    expect(source?.chain.chain).toBe("a");
    expect(source?.segments.at(-1)?.object.key).toBe(b.build().segments[0]?.object.key);
    expect(source?.keys.map((key) => key.chain)).toEqual(["a", "b"]);
  });

  it("names the versions that recorded the chains it reads, each once, in the order of its keys", () => {
    const upgraded = { engine: new FakeEngine({ versions: ["1.1", "1.2"] }), now: minute(1000) };
    const a = new ChainBuilder("a", { version: "1.1" }).backup(0, 5, 0, 2).log(0, 60, 0).close().build();
    const b = new ChainBuilder("b", { previous: "a", version: "1.2" }).log(60, 100, 6).close().build();
    const c = new ChainBuilder("c", { previous: "b", version: "1.2" })
      .backup(100, 105, 10, 11)
      .log(100, 150, 10)
      .build();
    expect(restoreSource([a, b, c], minute(10.5), upgraded)?.writtenBy).toEqual(["1.1", "1.2"]);
    expect(restoreSource([a, b, c], minute(3), upgraded)?.writtenBy).toEqual(["1.1"]);
  });

  it("bridges through a following chain whose full backup failed, to the window of the chain after it", () => {
    // Chain b's full backup failed: it lists only its log, from minute 6 to 10; then the agent opened chain c, whose
    // full backup ran from minute 10 to 11.
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).close().build();
    const b = new ChainBuilder("b", { previous: "a" }).log(60, 100, 6).close().build();
    const c = new ChainBuilder("c", { previous: "b" }).backup(100, 105, 10, 11).log(100, 150, 10).build();
    expect(windowOf([a, b, c])).toEqual([[2, before(15)]]);
    const source = restoreSource([a, b, c], minute(10.5), options);
    expect(source?.chain.chain).toBe("a");
    expect(source?.segments.at(-1)?.object.key).toBe(c.segments[0]?.object.key);
    expect(source?.keys.map((key) => key.chain)).toEqual(["a", "b", "c"]);
    expectEveryOfferedInstantRestores([a, b, c]);
  });

  it("never bridges a real gap, in the next chain or in the chain after it", () => {
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).close().build();
    // Positions 60 to 70 are lost: chain b, without a full backup, lists its log from 70 only.
    const gapInB = new ChainBuilder("b", { previous: "a" }).log(70, 100, 7).close().build();
    const c = new ChainBuilder("c", { previous: "b" }).backup(100, 105, 10, 11).log(100, 150, 10).build();
    expect(windowOf([a, gapInB, c])).toEqual([
      [2, before(6)],
      [11, before(15)],
    ]);
    // Positions 100 to 110 are lost: chain c lists its log from 110 only.
    const b = new ChainBuilder("b", { previous: "a" }).log(60, 100, 6).close().build();
    const gapInC = new ChainBuilder("c", { previous: "b" }).backup(110, 115, 11, 12).log(110, 150, 11).build();
    expect(windowOf([a, b, gapInC])).toEqual([
      [2, before(10)],
      [12, before(15)],
    ]);
  });

  it("never bridges two lineages, even through a chain without a full backup and with positions that continue", () => {
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).close().build();
    const b = new ChainBuilder("b", { lineage: "2", previous: "a" }).log(60, 100, 6).close().build();
    const c = new ChainBuilder("c", { lineage: "2", previous: "b" }).backup(100, 105, 10, 11).log(100, 150, 10).build();
    expect(windowOf([a, b, c], { engine: lineageBlind() })).toEqual([
      [2, before(6)],
      [11, before(15)],
    ]);
  });

  it("covers a new lineage from the full backup of its chain", () => {
    // A restore to minute 4 then a switchover: the agent follows the restored database, of lineage 2, in chain b.
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 80, 0);
    const b = new ChainBuilder("b", { lineage: "2", previous: "a" }).backup(40, 45, 10, 12).log(40, 100, 10);
    expect(windowOf([a.build(), b.build()])).toEqual([
      [2, before(8)],
      [12, before(16)],
    ]);
  });

  it("orders segments the agent listed out of order", () => {
    const chain = new ChainBuilder("a")
      .backup(0, 5, 0, 2)
      .segment(20, 30, 2, 3, { changes: [2, 3] })
      .segment(0, 10, 0, 1, { changes: [0, 1] })
      .segment(10, 20, 1, 2, { changes: [1, 2] })
      .build();
    expect(windowOf([chain])).toEqual([[2, before(3)]]);
  });

  it("refuses chains of two databases", () => {
    const other = { ...simple("b").build(), database: databaseId("billing") };
    expect(() => restoreWindow([simple().build(), other], options)).toThrow(/one database/u);
  });
});

describe("restoreSource", () => {
  function keysOf(chains: readonly ChainIndex[], target: number, given: Partial<WindowOptions> = {}): string[] {
    return restoreSource(chains, minute(target), { ...options, ...given })?.keys.map((key) => key.chain) ?? [];
  }

  it("is undefined outside the window", () => {
    expect(restoreSource([simple().build()], minute(1), options)).toBeUndefined();
    expect(restoreSource([simple().build()], minute(11), options)).toBeUndefined();
  });

  it("replays from the segment that holds the start of the backup to the first whose changes.end passes the target", () => {
    const source = restoreSource([simple().build()], minute(4.5), options);
    expect(source?.backups.map((backup) => backup.number)).toEqual([0]);
    expect(source?.segments.map((segment) => segment.name)).toEqual([
      "seg-000000",
      "seg-000010",
      "seg-000020",
      "seg-000030",
      "seg-000040",
    ]);
  });

  it("does not stop at a segment whose changes.end is before the target, whenever it was received", () => {
    // seg-000040 was received late, at minute 30, but proves only the changes made before minute 4.4.
    const chain = new ChainBuilder("a")
      .backup(0, 5, 0, 2)
      .log(0, 40, 0)
      .segment(40, 50, 30, 31, { changes: [4, 4.4] })
      .segment(50, 60, 31, 32, { changes: [4.4, 6] })
      .build();
    const source = restoreSource([chain], minute(4.5), options);
    expect(source?.segments.map((segment) => segment.name)).toEqual([
      "seg-000000",
      "seg-000010",
      "seg-000020",
      "seg-000030",
      "seg-000040",
      "seg-000050",
    ]);
  });

  it("replays through the segments without changes, after a restart of the agent, to the first that proves the target", () => {
    // The agent restarted at minute 20 and caught up positions 40 to 70 without marks, then marked again.
    const chain = new ChainBuilder("a")
      .backup(0, 5, 0, 2)
      .log(0, 40, 0)
      .log(40, 70, 20, { changes: false })
      .log(70, 100, 23)
      .build();
    expect(windowOf([chain])).toEqual([[2, before(26)]]);
    const source = restoreSource([chain], minute(10), options);
    expect(source?.segments.map((segment) => segment.name)).toEqual(
      [0, 10, 20, 30, 40, 50, 60, 70].map((at) => `seg-${String(at).padStart(6, "0")}`),
    );
  });

  it("does not stop at a segment whose changes.end is the target itself", () => {
    const chain = new ChainBuilder("a")
      .backup(0, 5, 0, 2)
      .segment(0, 10, 0, 3, { changes: [0, 3] })
      .segment(10, 20, 3, 5, { changes: [3, 5] })
      .segment(20, 30, 5, 8, { changes: [5, 8] })
      .build();
    // Every change made before minute 5 is in the log up to seg-000010; one made at minute 5 itself may be later.
    expect(restoreSource([chain], minute(5), options)?.segments.map((segment) => segment.name)).toEqual([
      "seg-000000",
      "seg-000010",
      "seg-000020",
    ]);
    expect(restoreSource([chain], new Date(minute(5).getTime() - 1), options)?.segments).toHaveLength(2);
  });

  it("reads the same proof as the window when the marks go back, after a clock set back between captures", () => {
    const chain = new ChainBuilder("a")
      .backup(0, 15, 0, 2)
      .segment(0, 10, 0, 3, { changes: [0, 30] })
      .segment(10, 20, 3, 4, { changes: [3, 4] })
      .build();
    expect(windowOf([chain])).toEqual([[2, before(30)]]);
    expect(restoreSource([chain], minute(20), options)?.segments.map((segment) => segment.name)).toEqual([
      "seg-000000",
      "seg-000010",
    ]);
    expectEveryOfferedInstantRestores([chain]);
  });

  it("restores every instant the window offers", () => {
    expectEveryOfferedInstantRestores([simple().build()]);
    expectEveryOfferedInstantRestores([
      new ChainBuilder("a")
        .backup(0, 5, 0, 2)
        .log(0, 40, 0)
        .log(40, 70, 20, { changes: false })
        .log(70, 100, 23)
        .build(),
    ]);
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).backup(30, 35, 3, 3.5).log(0, 60, 0).build();
    const b = new ChainBuilder("b", { previous: "a" }).backup(60, 65, 6, 7).log(60, 150, 6).build();
    expectEveryOfferedInstantRestores([a, b]);
    expectEveryOfferedInstantRestores([a, b], { now: minute(12.5) });
  });

  it("replays at least to the end of the backup", () => {
    const chain = new ChainBuilder("a").backup(0, 25, 0, 2).log(0, 60, 0).build();
    const source = restoreSource([chain], minute(2), options);
    expect(source?.segments.map((segment) => segment.name)).toEqual(["seg-000000", "seg-000010", "seg-000020"]);
  });

  it("never runs to the end of the log to reach an instant no changes.end proves", () => {
    expect(restoreSource([simple().build()], minute(before(10)), options)?.segments).toHaveLength(10);
    expect(restoreSource([simple().build()], minute(10), options)).toBeUndefined();
    const quiet = simple().segment(100, 110, 10, 11).build();
    expect(restoreSource([quiet], minute(10.5), options)).toBeUndefined();
  });

  it("starts from the newer chain when two chains have backups that ended at the same time", () => {
    const a = simple().build();
    const b = new ChainBuilder("b", { previous: "a" }).backup(0, 5, 0, 2).log(0, 100, 0).build();
    expect(restoreSource([b, a], minute(5), options)?.chain.chain).toBe("b");
  });

  it("starts from the latest incremental backup that ended before the target", () => {
    const chain = simple().backup(30, 35, 3, 4).backup(60, 65, 6, 7).build();
    const at = (target: number) => restoreSource([chain], minute(target), options);
    expect(at(3.5)?.backups.map((backup) => backup.number)).toEqual([0]);
    expect(at(5)?.backups.map((backup) => backup.number)).toEqual([0, 1]);
    expect(at(5)?.segments[0]?.name).toBe("seg-000030");
    expect(at(9)?.backups.map((backup) => backup.number)).toEqual([0, 1, 2]);
    expect(at(9)?.segments[0]?.name).toBe("seg-000060");
  });

  it("stops at an incremental backup that cannot be used, and at those after it", () => {
    const chain = simple().backup(30, 35, 3, 4).backup(60, 65, 6, 7).build();
    const broken = chain.backups[1]?.object.key ?? "";
    const source = restoreSource([chain], minute(9), { ...options, unusable: new Set([broken]) });
    expect(source?.backups.map((backup) => backup.number)).toEqual([0]);
    expect(source?.segments[0]?.name).toBe("seg-000000");
  });

  describe("chain keys", () => {
    // Chain b starts at minute 6: the log received from then on is encrypted with b's key.
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).log(60, 70, 6, { encryptedWith: "b" }).build();
    const b = new ChainBuilder("b", { previous: "a" }).backup(60, 65, 6, 7).log(60, 150, 6).build();

    it("opens only the chain's key for a target in its own log", () => {
      expect(keysOf([a, b], 4)).toEqual(["a"]);
    });

    it("opens the next chain's key for the log uploaded after the change of chain", () => {
      const source = restoreSource([a, b], minute(6.5), options);
      expect(source?.chain.chain).toBe("a");
      expect(source?.keys.map((key) => key.chain)).toEqual(["a", "b"]);
      expect(source?.keys[1]?.sealedKey).toEqual(b.sealedKeyObject);
    });

    it("opens a chain further on when the uploads lagged behind two changes of chain", () => {
      // The agent fell behind: chains b and c started before it uploaded the log of minutes 5 and 6.
      const lagging = new ChainBuilder("a")
        .backup(0, 5, 0, 2)
        .log(0, 50, 0)
        .log(50, 70, 5, { encryptedWith: "c" })
        .build();
      const c = new ChainBuilder("c", { previous: "b" }).backup(200, 205, 20, 21).log(200, 210, 20).build();
      expect(keysOf([lagging, b, c], 6.5)).toEqual(["a", "c"]);
    });

    it("starts from the newer chain once its full backup has ended", () => {
      expect(keysOf([a, b], 8)).toEqual(["b"]);
      expect(restoreSource([a, b], minute(7), options)?.chain.chain).toBe("b");
    });

    it("prefers the newer lineage where its chain and an older one both restore", () => {
      // The original kept being captured after the switchover to the restored database of lineage 2.
      const original = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 200, 0).build();
      const restored = new ChainBuilder("b", { lineage: "2", previous: "a" })
        .backup(40, 45, 10, 12)
        .log(40, 100, 10)
        .build();
      expect(restoreSource([original, restored], minute(14), options)?.chain.chain).toBe("b");
      expect(restoreSource([original, restored], minute(18), options)?.chain.chain).toBe("a");
    });
  });
});
