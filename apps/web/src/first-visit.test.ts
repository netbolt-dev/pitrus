import { ageStreamEncryption } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { endVisit, keepPendingFile, missingStep, pendingFile, visitGuard } from "./first-visit.js";

const DONE = {
  accountKey: true,
  masterKey: "kept",
  inPlace: { storage: true, platformAccess: true, alertChannel: true, recoveryCodes: true },
} as const;
const without = (
  place: Partial<Record<keyof typeof DONE.inPlace, boolean>>,
  masterKey: "kept" | "missing" = "kept",
) => ({
  ...DONE,
  masterKey,
  inPlace: { ...DONE.inPlace, ...place },
});
/** An installation right after its first account. */
const STARTED = without(
  { storage: false, platformAccess: false, alertChannel: false, recoveryCodes: false },
  "missing",
);

describe("the steps of the first visit", () => {
  it("come in their order, the first one missing being the next one", () => {
    expect(missingStep({ ...STARTED, accountKey: false })).toBe("account");
    expect(missingStep(STARTED)).toBe("storage");
    expect(missingStep(without({ platformAccess: false, recoveryCodes: false }, "missing"))).toBe("platform");
    expect(missingStep(without({ recoveryCodes: false }, "missing"))).toBe("rescue-file");
    expect(missingStep(without({ recoveryCodes: false }))).toBe("recovery-codes");
    expect(missingStep(DONE)).toBeUndefined();
  });

  it("are not over because the rescue file was downloaded: its key is recorded last", () => {
    expect(missingStep(without({}, "missing"))).toBe("rescue-file");
  });

  it("do not wait for the alerts, which are optional", () => {
    expect(missingStep(without({ alertChannel: false }))).toBeUndefined();
  });
});

describe("the pages open during the visit", () => {
  it("are the step to do and those before it", () => {
    const atPlatform = without({ platformAccess: false }, "missing");
    expect(visitGuard(atPlatform, "visit-platform")).toBeUndefined();
    expect(visitGuard(atPlatform, "visit-storage")).toBeUndefined();
    expect(visitGuard(atPlatform, "visit-rescue-file")).toBe("visit-platform");
    expect(visitGuard(atPlatform, "visit-done")).toBe("visit-platform");
  });

  it("say where the visit stopped, whatever other page is asked for", () => {
    expect(visitGuard(STARTED, "overview")).toBe("visit");
    expect(visitGuard(STARTED, "databases")).toBe("visit");
    expect(visitGuard(STARTED, "visit")).toBeUndefined();
  });

  it("are one page for what the account itself lacks", () => {
    expect(visitGuard({ ...STARTED, accountKey: false }, "overview")).toBe("key-setup");
    expect(visitGuard({ ...STARTED, accountKey: false }, "key-setup")).toBeUndefined();
    expect(visitGuard(without({ recoveryCodes: false }), "overview")).toBe("visit-codes");
    expect(visitGuard(without({ recoveryCodes: false }), "visit-codes")).toBeUndefined();
  });

  it("are over once every mandatory step is done, but the optional one and the last page", () => {
    const noAlerts = without({ alertChannel: false });
    expect(visitGuard(noAlerts, "visit-alerts")).toBeUndefined();
    expect(visitGuard(DONE, "visit-alerts")).toBe("overview");
    expect(visitGuard(DONE, "visit-done")).toBeUndefined();
    for (const page of ["visit", "visit-storage", "visit-platform", "visit-rescue-file", "visit-codes", "key-setup"]) {
      expect(visitGuard(DONE, page), page).toBe("overview");
    }
    expect(visitGuard(DONE, "databases")).toBeUndefined();
  });
});

it("holds the rescue file until its key is recorded", async () => {
  const pair = await ageStreamEncryption.generateKeyPair();
  expect(pendingFile()).toBeUndefined();
  keepPendingFile({ pair, text: "the file" });
  expect(pendingFile()?.text).toBe("the file");
  endVisit();
  expect(pendingFile()).toBeUndefined();
});
