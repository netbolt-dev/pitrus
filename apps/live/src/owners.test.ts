import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createdByTheTrial, forgetOwners, ofTheOwners, ownersInPath, readOwners, writeOwners } from "./owners.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the owners of a trial", () => {
  it("are read from the paths of the API that name an agent or a procedure", () => {
    expect(ownersInPath("/api/agents/agent-abc234/signing-key")).toEqual(["agent-abc234"]);
    expect(ownersInPath("/api/procedures/iabcdefghijklmno/run")).toEqual(["iabcdefghijklmno"]);
    expect(ownersInPath("/api/agents")).toEqual([]);
    expect(ownersInPath("/api/protections/db-abc/deactivation")).toEqual([]);
    expect(ownersInPath("/api/procedures/..%2F/run")).toEqual([]);
  });

  it("are written down once each, kept after a trial that died, and forgotten once put away", () => {
    const folder = mkdtempSync(join(tmpdir(), "pitrus-owners-"));
    folders.push(folder);
    const file = join(folder, "git", "pitrus-live", "s16-owners");
    expect(readOwners(file)).toEqual([]);
    writeOwners(file, ["agent-abc234"]);
    writeOwners(file, ["agent-abc234", "iabcdefghijklmno", "Not An Owner"]);
    expect(readOwners(file)).toEqual(["agent-abc234", "iabcdefghijklmno"]);
    forgetOwners(file);
    expect(readOwners(file)).toEqual([]);
  });

  it("own the names Pitrus derives for them, and no other", () => {
    const owners = ["agent-abc234", "iabcdefghijklmno"];
    for (const name of [
      "pitrus-agent-agent-abc234",
      "pitrus-agent-agent-abc234--wipe",
      "pitrus-version-iabcdefghijklmno",
      "pitrus-install-iabcdefghijklmno-check",
    ]) {
      expect(ofTheOwners(name, owners)).toBe(true);
    }
    for (const name of [
      "pitrus-agent-agent-abc2345",
      "pitrus-agent-agent-abc",
      "agent-abc234",
      "s16-orders",
      "pitrus-agent-agent-xyz777",
    ]) {
      expect(ofTheOwners(name, owners)).toBe(false);
    }
    expect(ofTheOwners("pitrus-agent-agent-abc234", [])).toBe(false);
  });

  it("own the service of an agent whose identifier is ten letters and digits, as the interface makes them", () => {
    const owners = ownersInPath("/api/agents/k3j5h2m7qa/signing-key");
    expect(owners).toEqual(["k3j5h2m7qa"]);
    for (const name of ["pitrus-agent-k3j5h2m7qa", "pitrus-agent-k3j5h2m7qa--wipe"]) {
      expect(ofTheOwners(name, owners), name).toBe(true);
    }
    for (const name of ["pitrus-agent-k3j5h2m7qab", "pitrus-agent-agent-k3j5h2m7qa", "pitrus-agent-x3j5h2m7qa"]) {
      expect(ofTheOwners(name, owners), name).toBe(false);
    }
  });
});

describe("the services a trial puts away", () => {
  it("are the new ones of its step or of its owners, never a neighbour's", () => {
    const before = new Set(["s17-sealed-18", "pitrus-agent-agent-old111"]);
    const owners = ["agent-abc234", "p9k2x"];
    for (const name of ["s17-manual-17", "pitrus-agent-agent-abc234", "pitrus-restore-p9k2x-fill"]) {
      expect(createdByTheTrial(name, before, "s17-", owners), name).toBe(true);
    }
    for (const name of [
      // There before the trial started.
      "s17-sealed-18",
      "pitrus-agent-agent-old111",
      // A neighbouring trial's, created meanwhile: another step, another owner.
      "s16-orders",
      "pitrus-agent-agent-xyz777",
      "pitrus-restore-q1w2e3-fill",
      "shared-postgres",
    ]) {
      expect(createdByTheTrial(name, before, "s17-", owners), name).toBe(false);
    }
  });
});
