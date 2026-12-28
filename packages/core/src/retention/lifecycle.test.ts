import { describe, expect, it } from "vitest";

import {
  type BucketRule,
  INCOMPLETE_UPLOAD_DAYS,
  lifecycleDays,
  lifecycleGuide,
  NONCURRENT_DAYS,
  RESTORE_INPUTS_DAYS,
  reviewLifecycleRules,
} from "./lifecycle.js";
import { historyExposure, historyUnprotected } from "./protection.js";

const DAY = 86_400_000;
const PREFIX = "pitrus/";
const guide = { prefix: PREFIX, keep: 30 * DAY, fullEvery: 7 * DAY };

function rule(id: string, given: Partial<BucketRule>): BucketRule {
  return { id, enabled: true, prefix: PREFIX, tags: {}, ...given };
}

function review(rules: readonly BucketRule[], versioned?: boolean) {
  return reviewLifecycleRules({ ...guide, bucketRules: rules, ...(versioned === undefined ? {} : { versioned }) });
}

describe("lifecycleGuide", () => {
  it("expires backups and log once the kept duration, a schedule and a day have passed", () => {
    expect(lifecycleDays(guide)).toBe(38);
    expect(lifecycleDays({ keep: 30 * DAY + 1, fullEvery: 7 * DAY })).toBe(39);
  });

  it("gives one rule per place that may expire, by its tag, under the installation's folder, the states with them", () => {
    const rules = lifecycleGuide(guide).filter(
      (given) => given.abortIncompleteAfterDays === undefined && given.id !== "pitrus-restore-inputs",
    );
    expect(rules.map((given) => given.tags)).toEqual([
      { "pitrus-place": "backup" },
      { "pitrus-place": "basis" },
      { "pitrus-place": "segment" },
      { "pitrus-place": "current-segment" },
      { "pitrus-place": "state" },
    ]);
    expect(rules.at(-1)?.id).toBe("pitrus-state");
    expect(new Set(rules.map((given) => given.prefix))).toEqual(new Set([PREFIX]));
    expect(new Set(rules.map((given) => given.expireAfterDays))).toEqual(new Set([38]));
    expect(new Set(rules.map((given) => given.expireNoncurrentAfterDays))).toEqual(new Set([NONCURRENT_DAYS]));
  });

  it("expires the restores' inputs in their own folder, which a key that only writes leaves behind", () => {
    expect(lifecycleGuide(guide).find((given) => given.id === "pitrus-restore-inputs")).toEqual({
      id: "pitrus-restore-inputs",
      enabled: true,
      prefix: `${PREFIX}restores/`,
      tags: {},
      expireAfterDays: RESTORE_INPUTS_DAYS,
      expireNoncurrentAfterDays: NONCURRENT_DAYS,
    });
    // The guide's rules, read back, raise no problem: the rule of the inputs takes no chain.
    expect(review(lifecycleGuide(guide), true).problems).toEqual([]);
  });

  it("abandons the uploads in parts never completed, which a key that only writes cannot abandon", () => {
    expect(lifecycleGuide(guide).at(-1)).toEqual({
      id: "pitrus-incomplete-uploads",
      enabled: true,
      prefix: PREFIX,
      tags: {},
      abortIncompleteAfterDays: INCOMPLETE_UPLOAD_DAYS,
    });
  });

  it("is what the review accepts without a problem", () => {
    const result = review(lifecycleGuide(guide), true);
    expect(result.problems).toEqual([]);
    expect(result.rules).toEqual(
      ["backup", "basis", "segment", "current-segment"].map((place) => ({ places: [place], age: 38 * DAY })),
    );
  });
});

describe("reviewLifecycleRules", () => {
  it("says that every backup and every state is kept for ever without a rule", () => {
    expect(review([]).problems).toEqual([
      { kind: "kept-for-ever", places: ["backup", "basis", "segment", "current-segment", "state"] },
    ]);
  });

  it("says that the states are kept for ever under the rules of an earlier guide, which had none for them", () => {
    const earlier = lifecycleGuide(guide).filter((given) => given.id !== "pitrus-state");
    expect(review(earlier, true).problems).toEqual([{ kind: "kept-for-ever", places: ["state"] }]);
    // A rule that only deletes their versions no longer current keeps their keys.
    const versionsOnly = rule("state", { tags: { "pitrus-place": "state" }, expireNoncurrentAfterDays: 1 });
    expect(review([...earlier, versionsOnly], true).problems).toEqual([{ kind: "kept-for-ever", places: ["state"] }]);
  });

  it("refuses a rule without a tag on the installation: it takes whole chains and the agents' documents", () => {
    const result = review([...lifecycleGuide(guide), rule("all", { prefix: "", expireAfterDays: 90 })]);
    expect(result.problems).toEqual([
      { kind: "takes-chains", rule: "all" },
      { kind: "takes-documents", rule: "all" },
    ]);
    expect(result.rules).toContainEqual({
      places: ["index", "sealed-key", "backup", "basis", "segment", "current-segment"],
      age: 90 * DAY,
    });
  });

  it("tells a rule on the folder of a database's chains from one that reaches an agent's documents", () => {
    expect(
      review([rule("chains", { prefix: `${PREFIX}agent-1/orders/`, expireAfterDays: 90 })]).problems,
    ).toContainEqual({ kind: "takes-chains", rule: "chains" });
    expect(
      review([rule("chains", { prefix: `${PREFIX}agent-1/orders/`, expireAfterDays: 90 })]).problems,
    ).not.toContainEqual({ kind: "takes-documents", rule: "chains" });
    expect(review([rule("agent", { prefix: `${PREFIX}agent-1/`, expireAfterDays: 90 })]).problems).toContainEqual({
      kind: "takes-documents",
      rule: "agent",
    });
    expect(review([rule("agent", { prefix: `${PREFIX}agent-1/ag`, expireAfterDays: 90 })]).problems).toContainEqual({
      kind: "takes-documents",
      rule: "agent",
    });
    // The states only: an agent that writes has a newest key less than a minute old (docs/adr/0061).
    expect(review([rule("state", { prefix: `${PREFIX}agent-1/st`, expireAfterDays: 90 })]).problems).not.toContainEqual(
      { kind: "takes-documents", rule: "state" },
    );
  });

  it("refuses a rule on indexes or sealed keys, and takes one on the states", () => {
    const result = review([
      ...lifecycleGuide(guide),
      rule("index", { tags: { "pitrus-place": "index" }, expireAfterDays: 90 }),
      rule("key", { tags: { "pitrus-place": "sealed-key" }, expireAfterDays: 90 }),
      rule("state", { tags: { "pitrus-place": "state" }, expireAfterDays: 1 }),
    ]);
    expect(result.problems).toEqual([
      { kind: "takes-chains", rule: "index" },
      { kind: "takes-chains", rule: "key" },
    ]);
    // A state is no object of a chain: its rule does not change the window.
    expect(result.rules.flatMap((given) => given.places)).not.toContain("state");
  });

  it("counts a rule on indexes or sealed keys in what the bucket deletes, which takes the window with them", () => {
    const { rules } = review([
      ...lifecycleGuide(guide),
      rule("index", { tags: { "pitrus-place": "index" }, expireAfterDays: 90 }),
      rule("key", { tags: { "pitrus-place": "sealed-key" }, expireAfterDays: 60 }),
    ]);
    expect(rules).toContainEqual({ places: ["index"], age: 90 * DAY });
    expect(rules).toContainEqual({ places: ["sealed-key"], age: 60 * DAY });
  });

  it("reports a rule it does not read even when it names no number of days: an expiry at a date takes everything", () => {
    expect(review([...lifecycleGuide(guide), rule("dated", { unread: true })], true).problems).toEqual([
      { kind: "unread", rule: "dated" },
    ]);
  });

  it("says when backups or log expire sooner than the kept duration needs", () => {
    const rules = lifecycleGuide(guide).map((given) =>
      given.tags["pitrus-place"] === "segment" ? { ...given, expireAfterDays: 10 } : given,
    );
    expect(review(rules, true).problems).toEqual([{ kind: "too-short", rule: "pitrus-segment", days: 10, needed: 38 }]);
  });

  it("leaves out rules that are disabled, of another folder, of other tags, or of the tool backups", () => {
    const result = review([
      rule("off", { enabled: false, expireAfterDays: 1 }),
      rule("other", { prefix: "elsewhere/", expireAfterDays: 1 }),
      rule("tagged", { tags: { team: "data" }, expireAfterDays: 1 }),
      rule("two", { tags: { "pitrus-place": "backup", team: "data" }, expireAfterDays: 1 }),
      rule("tools", { prefix: `${PREFIX}interface/`, expireAfterDays: 1 }),
      rule("inputs", { prefix: `${PREFIX}restores/`, expireAfterDays: 1 }),
    ]);
    expect(result.rules).toEqual([]);
    expect(result.problems.map((problem) => problem.kind)).toEqual(["kept-for-ever"]);
  });

  it("reports a rule it does not read, and the versions a bucket keeps without a rule to delete them", () => {
    const rules = lifecycleGuide(guide).map((given) => ({ ...given, expireNoncurrentAfterDays: undefined }));
    const without = rules.map(({ expireNoncurrentAfterDays: _days, ...kept }) => kept);
    expect(review(without, true).problems).toEqual([{ kind: "versions-kept" }]);
    expect(review(without, false).problems).toEqual([]);
    expect(review([...without, rule("odd", { unread: true, expireAfterDays: 3 })]).problems).toEqual([
      { kind: "unread", rule: "odd" },
    ]);
  });
});

describe("historyExposure", () => {
  const at = new Date(0);

  it("is unprotected whenever Pitrus deletes", () => {
    expect(historyExposure("pitrus")).toBe("pitrus-deletes");
    expect(historyExposure("pitrus", { checkedAt: at, deletes: false, versioning: "enabled" })).toBe("pitrus-deletes");
  });

  it("is protected only once a check proved that the key may not delete, in a bucket that keeps versions", () => {
    expect(
      historyExposure("lifecycle-rules", { checkedAt: at, deletes: false, versioning: "enabled" }),
    ).toBeUndefined();
    expect(historyUnprotected("none", { checkedAt: at, deletes: false, versioning: "enabled" })).toBe(false);
    expect(historyUnprotected("none", { checkedAt: at, deletes: true, erases: false })).toBe(false);
  });

  it("is unprotected before any check, and after checks that never told whether the key deletes", () => {
    expect(historyExposure("lifecycle-rules")).toBe("key-unchecked");
    expect(historyExposure("none", { checkedAt: at })).toBe("key-unchecked");
    expect(historyExposure("lifecycle-rules", { checkedAt: at, versioning: "enabled" })).toBe("key-unchecked");
  });

  it("is unprotected with a key that erases, or deletes without the check telling whether the bucket keeps it", () => {
    expect(historyExposure("lifecycle-rules", { checkedAt: at, deletes: true, erases: true })).toBe("key-erases");
    expect(historyExposure("none", { checkedAt: at, deletes: true })).toBe("key-erases");
  });

  it("is unprotected in a bucket that keeps no versions, where a key that only writes erases by writing over", () => {
    expect(historyExposure("lifecycle-rules", { checkedAt: at, deletes: false, versioning: "off" })).toBe("overwrites");
    expect(historyExposure("none", { checkedAt: at, deletes: false, versioning: "suspended" })).toBe("overwrites");
  });

  it("is unprotected when the check could not read whether the bucket keeps versions, unless a deletion proved it", () => {
    expect(historyExposure("lifecycle-rules", { checkedAt: at, deletes: false })).toBe("versioning-unread");
    expect(historyExposure("none", { checkedAt: at, deletes: true, erases: false })).toBeUndefined();
  });
});
