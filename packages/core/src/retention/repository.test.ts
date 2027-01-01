import { describe, expect, it } from "vitest";

import { AGENT, ChainBuilder, DATABASE, engine, minute, minutes } from "../backup/chains.test-support.js";
import type { ChainIndex } from "../repository/chain-index.js";
import { databaseId, indexPartKey } from "../repository/layout.js";
import type { RepositoryIssue } from "../repository/verification.js";
import { chainPath, chainsByDatabase, explainAbsences, repositoryRetention } from "./repository.js";
import { followRules, type LifecycleRule, type RetentionPolicy } from "./retention.js";

const NOW = 350;
const engines = (name: string) => (name === engine.name ? engine : undefined);

function chainAt(id: string, start: number, until: number, options: { previous?: string; open?: boolean } = {}) {
  const builder = new ChainBuilder(id, options.previous === undefined ? {} : { previous: options.previous })
    .backup(start * 10, start * 10 + 5, start, start + 1)
    .log(start * 10, until * 10, start);
  return (options.open === true ? builder : builder.close()).build();
}

const a = chainAt("a", 0, 101);
const b = chainAt("b", 100, 201, { previous: "a" });
const c = chainAt("c", 200, 301, { previous: "b" });
const d = chainAt("d", 300, NOW, { previous: "c", open: true });
const chains = [a, b, c, d];
// The same chains, of a second database.
const other = databaseId("invoices");
const elsewhere = chains.map((chain): ChainIndex => ({ ...chain, database: other }));
const pitrus: RetentionPolicy = { kind: "pitrus", keep: minutes(100) };

describe("repositoryRetention", () => {
  it("deletes, database by database, what Pitrus's retention lets go", () => {
    const result = repositoryRetention({
      chains: [...chains, ...elsewhere],
      policy: () => pitrus,
      engine: engines,
      now: minute(NOW),
    });
    expect(result.deletions.map((entry) => [entry.database, entry.deletions.map((chain) => chain.chain)])).toEqual([
      [other, ["a", "b"]],
      [DATABASE, ["a", "b"]],
    ]);
    expect(result.blocked).toEqual([]);
  });

  it("deletes nothing with lifecycle rules or nothing deleted, nor for a database of an engine it lacks", () => {
    for (const policy of [{ kind: "none" }, { kind: "lifecycle-rules", rules: [] }] as const) {
      expect(
        repositoryRetention({ chains, policy: () => policy, engine: engines, now: minute(NOW) }).deletions,
      ).toEqual([]);
    }
    expect(repositoryRetention({ chains, policy: () => pitrus, engine: () => undefined, now: minute(NOW) })).toEqual({
      deletions: [],
      blocked: [],
    });
  });

  it("signals an old chain left open, which stops the deletions after it", () => {
    const stuck = chainAt("b", 100, 201, { previous: "a", open: true });
    const result = repositoryRetention({
      chains: [a, stuck, c, d],
      policy: () => pitrus,
      engine: engines,
      now: minute(NOW),
    });
    expect(result.blocked).toEqual([{ agent: AGENT, database: DATABASE, chains: ["b"] }]);
    expect(result.deletions.flatMap((entry) => entry.deletions.map((chain) => chain.chain))).toEqual(["a"]);
  });

  it("deletes every chain of an abandoned database once the kept duration is past", () => {
    const closed = [a, b, c, chainAt("d", 300, NOW, { previous: "c" })];
    const result = repositoryRetention({
      chains: [...closed, ...elsewhere],
      policy: () => ({ kind: "pitrus", keep: minutes(10) }),
      engine: engines,
      now: minute(NOW + 20),
      abandoned: (_agent, database) => database === DATABASE,
    });
    expect(result.deletions.map((entry) => [entry.database, entry.deletions.map((chain) => chain.chain)])).toEqual([
      [other, ["a", "b", "c"]],
      [DATABASE, ["a", "b", "c", "d"]],
    ]);
  });

  it("keeps each database for its own duration: a shorter one takes nothing from the other", () => {
    const result = repositoryRetention({
      chains: [...chains, ...elsewhere],
      policy: (_agent, database) => ({ kind: "pitrus", keep: minutes(database === other ? 40 : 200) }),
      engine: engines,
      now: minute(NOW),
    });
    expect(result.deletions.map((entry) => [entry.database, entry.deletions.map((chain) => chain.chain)])).toEqual([
      [other, ["a", "b", "c"]],
      [DATABASE, ["a"]],
    ]);
  });
});

describe("explainAbsences", () => {
  const issue = (kind: RepositoryIssue["kind"], key: string): RepositoryIssue => ({ kind, key, message: "" });
  const full = (chain: ChainIndex) => chain.backups[0]?.object.key ?? "";
  const recorded = (chain: ChainIndex) =>
    new Map([[chainPath(chain), [full(chain), indexPartKey(chain.agent, chain.database, chain.chain, 0)]]]);

  it("explains every absence of a chain Pitrus recorded before deleting it", () => {
    const part = indexPartKey(a.agent, a.database, a.chain, 0);
    const issues = [
      issue("missing-object", full(a)),
      issue("rolled-back", part),
      issue("missing-index", chainPath(a)),
      issue("digest-mismatch", full(a)),
      issue("missing-object", full(c)),
    ];
    const explained = explainAbsences({
      issues,
      chains,
      rules: [],
      engine: engines,
      now: minute(NOW),
      deleted: recorded(a),
    });
    expect([...explained].sort()).toEqual([chainPath(a), full(a), part].sort());
  });

  it("never explains the objects of a chain Pitrus would delete but did not record: an attack or a fault", () => {
    const issues = [issue("missing-object", full(a)), issue("missing-index", chainPath(b))];
    expect(explainAbsences({ issues, chains, rules: [], engine: engines, now: minute(NOW) })).toEqual(new Set());
  });

  it("explains what lifecycle rules expired, and nothing too young", () => {
    const rules: LifecycleRule[] = [{ places: ["backup"], age: minutes(150) }];
    const issues = [issue("missing-object", full(a)), issue("missing-object", full(c))];
    const explained = explainAbsences({ issues, chains, rules, engine: engines, now: minute(NOW) });
    expect(explained.size).toBe(1);
    expect(explained.has(full(a))).toBe(true);
    // The index part of a chain the rules never select is never explained.
    const index = indexPartKey(a.agent, a.database, a.chain, 0);
    expect(
      explainAbsences({
        issues: [issue("missing-object", index)],
        chains,
        rules,
        engine: engines,
        now: minute(NOW),
      }),
    ).toEqual(new Set());
  });

  it("explains nothing of a database by the rule of another one's folder", () => {
    const moved = elsewhere.map((chain): ChainIndex => ({
      ...chain,
      backups: chain.backups.map((backup) => ({
        ...backup,
        object: { ...backup.object, key: backup.object.key.replace(`/${DATABASE}/`, `/${other}/`) },
      })),
    }));
    const [theirs] = moved;
    if (theirs === undefined) throw new Error("No chain.");
    const issues = [issue("missing-object", full(a)), issue("missing-object", full(theirs))];
    const rules: LifecycleRule[] = [{ places: ["backup"], age: minutes(150), prefix: `${AGENT}/${other}/` }];
    const explained = explainAbsences({
      issues,
      chains: [...chains, ...moved],
      rules,
      engine: engines,
      now: minute(NOW),
    });
    expect([...explained]).toEqual([full(theirs)]);
  });

  it("still explains what a rule expired before a longer one replaced it, and nothing gone since", () => {
    const short: LifecycleRule = { places: ["backup"], age: minutes(100) };
    const long: LifecycleRule = { places: ["backup"], age: minutes(1000) };
    const history = followRules({ current: [short], past: [] }, [long], minute(NOW - 100));
    const issues = [issue("missing-object", full(a)), issue("missing-object", full(c))];
    const explain = (rules: readonly LifecycleRule[]) =>
      explainAbsences({ issues, chains, rules, engine: engines, now: minute(NOW) });
    expect(explain(history.current)).toEqual(new Set());
    expect([...explain([...history.current, ...history.past])]).toEqual([full(a)]);
  });

  it("groups chains by database", () => {
    expect(chainsByDatabase([...chains, ...elsewhere]).map((group) => [group.database, group.chains.length])).toEqual([
      [other, 4],
      [DATABASE, 4],
    ]);
  });
});
