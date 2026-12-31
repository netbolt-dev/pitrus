import { describe, expect, it } from "vitest";

import { DEFAULT_BACKUP_SCHEDULE } from "../backup/schedule.js";
import { bucketErasureDays, erasedAfterDays, type ErasureContext, erasureMargins } from "./erasure.js";
import { folderExpiry, lifecycleGuide } from "./lifecycle.js";

const DAY = 86_400_000;
const daily: ErasureContext = { schedule: DEFAULT_BACKUP_SCHEDULE, incrementalBackups: true };
/** An engine without incremental backups: a segment of a quiet database stays open for a week. */
const weekly: ErasureContext = { ...daily, incrementalBackups: false };

function delay(keepDays: number, ...given: Parameters<typeof erasureMargins>): number | undefined {
  const margins = erasureMargins(...given);
  return margins === undefined ? undefined : erasedAfterDays(keepDays, margins);
}

describe("erasureMargins", () => {
  it("counts from the deletion in the database, the log held open included", () => {
    expect(delay(30, "lifecycle-rules", daily)).toBe(48);
    expect(delay(30, "lifecycle-rules", weekly)).toBe(54);
    expect(delay(13, "lifecycle-rules", daily)).toBe(31);
    expect(delay(13, "lifecycle-rules", weekly)).toBe(37);
    // What keeps within thirty days.
    expect(delay(12, "lifecycle-rules", daily)).toBe(30);
    expect(delay(6, "lifecycle-rules", weekly)).toBe(30);
  });

  it("leaves the versions out in a bucket that keeps none, and counts them when it could not be read", () => {
    expect(delay(13, "lifecycle-rules", { ...daily, versioned: false })).toBe(23);
    expect(delay(13, "lifecycle-rules", { ...daily, versioned: true })).toBe(31);
  });

  it("follows Pitrus's own deletions, whose versions stay for ever without a rule", () => {
    expect(delay(13, "pitrus", { ...daily, versioned: false })).toBe(22);
    expect(delay(13, "pitrus", { ...daily, versioned: true })).toBe(30);
    expect(delay(13, "pitrus", { ...daily, versioned: true }, null)).toBeUndefined();
    expect(delay(13, "pitrus", { ...daily, versioned: false }, null)).toBe(22);
  });

  it("is never shorter than the lock of the bucket", () => {
    const locked = { ...daily, objectLockDays: 60 };
    expect(delay(13, "lifecycle-rules", locked)).toBe(62);
    expect(delay(13, "pitrus", locked)).toBe(62);
    expect(delay(90, "lifecycle-rules", locked)).toBe(108);
    expect(delay(13, "lifecycle-rules", { ...daily, objectLockDays: null })).toBe(31);
  });
});

describe("bucketErasureDays", () => {
  it("gives, from the rules read, what the margins promise from the rules guided", () => {
    for (const keepDays of [1, 6, 12, 13, 30, 365]) {
      const rules = lifecycleGuide({ prefix: "pitrus/", keep: keepDays * DAY, fullEvery: daily.schedule.fullEvery });
      for (const context of [daily, weekly, { ...daily, versioned: false }, { ...daily, objectLockDays: 40 }]) {
        expect(bucketErasureDays(folderExpiry(rules, "pitrus/"), context)).toBe(
          delay(keepDays, "lifecycle-rules", context),
        );
      }
    }
  });

  it("has no end when a rule is missing, or when the versions stay", () => {
    expect(bucketErasureDays({}, daily)).toBeUndefined();
    expect(bucketErasureDays({ days: 20 }, daily)).toBeUndefined();
    expect(bucketErasureDays({ days: 20 }, { ...daily, versioned: false })).toBe(22);
  });
});
