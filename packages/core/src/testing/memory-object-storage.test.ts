import { describe, expect, it } from "vitest";

import { ContractViolation } from "./contract.js";
import { MemoryObjectStorage } from "./memory-object-storage.js";
import { objectStorageContract } from "./object-storage-contract.js";

describe("the object storage in memory", () => {
  for (const check of objectStorageContract) {
    it(check.name, () => check.run({ storage: new MemoryObjectStorage(), prefix: "tests/" }));
  }

  it("is caught by the contract when it lists out of order or misreports a size", async () => {
    const unordered = new MemoryObjectStorage();
    unordered.list = async function* (prefix: string) {
      const keys = MemoryObjectStorage.prototype.keys.call(unordered);
      for (const key of keys.filter((key) => key.startsWith(prefix)).reverse()) {
        await Promise.resolve();
        yield key;
      }
    };
    const misreporting = new MemoryObjectStorage();
    misreporting.stat = async (key) => {
      const stat = await MemoryObjectStorage.prototype.stat.call(misreporting, key);
      return stat && { size: stat.size + 1 };
    };

    const listing = objectStorageContract.find((check) => check.name.startsWith("lists"));
    const reading = objectStorageContract.find((check) => check.name.startsWith("gives back"));
    await expect(listing?.run({ storage: unordered })).rejects.toBeInstanceOf(ContractViolation);
    await expect(reading?.run({ storage: misreporting })).rejects.toBeInstanceOf(ContractViolation);
  });
});
