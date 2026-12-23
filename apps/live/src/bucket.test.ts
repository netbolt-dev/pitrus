import type { ObjectStorage } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { emptyStorage, stepBucketPrefix } from "./bucket.js";

/** A storage that keeps keys in memory, and may write one more after a listing, as an agent still running would. */
function memoryStorage(keys: string[], writeAfterList?: string): ObjectStorage {
  const stored = new Set(keys);
  let listings = 0;
  return {
    put: () => Promise.resolve(),
    get: () => Promise.resolve(undefined),
    stat: () => Promise.resolve(undefined),
    delete: (key: string) => {
      stored.delete(key);
      return Promise.resolve();
    },
    async *list() {
      const snapshot = [...stored];
      listings++;
      if (listings === 1 && writeAfterList !== undefined) stored.add(writeAfterList);
      for (const key of snapshot) yield await Promise.resolve(key);
    },
  };
}

describe("the step's folder in the bucket", () => {
  it("is pitrus-v1/<step>/", () => {
    expect(stepBucketPrefix("s10")).toBe("pitrus-v1/s10/");
    expect(stepBucketPrefix("s27b")).toBe("pitrus-v1/s27/b/");
  });

  it("is emptied, and the count of what was deleted returned", async () => {
    expect(await emptyStorage(memoryStorage(["a", "b/c"]), "the run")).toBe(2);
  });

  it("fails when an object is left after it was emptied, naming how many, not which", async () => {
    await expect(emptyStorage(memoryStorage(["a"], "state/s10-agent"), "the run")).rejects.toThrow(
      /^1 object\(s\) are left in the run after it was emptied\.$/u,
    );
  });
});
