import { describe, expect, it } from "vitest";

import type { KeysOverview } from "../api.js";
import { backupsClosedTo } from "./closed.js";

type Holder = KeysOverview["administrators"][number];

function overview(kept: boolean | undefined, account: Partial<Holder>): KeysOverview {
  return {
    masterKey: kept === undefined ? null : { publicKey: "master", kept, createdAt: "2026-12-26T10:00:00Z" },
    administrators: [{ id: "ada", publicKey: "own", masterKey: false, keyConfirmed: false, ...account }],
  } as unknown as KeysOverview;
}

describe("backups closed to an account", () => {
  it("are those of an account without a copy of the master key Pitrus keeps", () => {
    expect(backupsClosedTo(overview(true, { keyConfirmed: true }), "ada")).toBe(true);
    expect(backupsClosedTo(overview(true, { masterKey: true }), "ada")).toBe(false);
  });

  it("are those of an account nobody vouched for, when each gives the file", () => {
    expect(backupsClosedTo(overview(false, {}), "ada")).toBe(true);
    expect(backupsClosedTo(overview(false, { keyConfirmed: true }), "ada")).toBe(false);
  });

  it("are nothing to say before the master key, or of an account still being made", () => {
    expect(backupsClosedTo(overview(undefined, {}), "ada")).toBe(false);
    expect(backupsClosedTo(overview(true, { publicKey: null }), "ada")).toBe(false);
    expect(backupsClosedTo(overview(true, {}), "grace")).toBe(false);
  });
});
