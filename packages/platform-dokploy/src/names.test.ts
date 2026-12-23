import { describe, expect, it } from "vitest";

import {
  appNameFor,
  CREATED_MARK,
  createdByPitrus,
  databaseRefShown,
  PANEL_SERVER,
  postgresIdOf,
  postgresRef,
  serverIdOf,
  serverNameIn,
  serverRefShown,
  STARTED_MARK,
  startedByPitrus,
} from "./names.js";

describe("the references of manual mode", () => {
  it("give a database the reference the listing gives it, from its identifier or the address of its page", () => {
    expect(databaseRefShown(" Vb3kQ9xZr-T_2mPq8sWnL ")).toBe(postgresRef("Vb3kQ9xZr-T_2mPq8sWnL"));
    const page = "https://panel.example.test/dashboard/project/x/environment/y/services/postgres/Vb3kQ9xZr-T_2mPq8sWnL";
    expect(databaseRefShown(page)).toBe(postgresRef("Vb3kQ9xZr-T_2mPq8sWnL"));
    expect(databaseRefShown(`${page}/?tab=general`)).toBe(postgresRef("Vb3kQ9xZr-T_2mPq8sWnL"));
    // The appName the page shows under its title is no identifier: it would protect the database a second time.
    for (const wrong of [
      "",
      "postgres:p1",
      "two words",
      "p1/p2",
      "https://panel.example.test/dashboard",
      "orders-db-parse-online-bandwidth-3j4k5h",
      "p1Ab-_2",
    ]) {
      expect(databaseRefShown(wrong), wrong).toBeUndefined();
    }
  });

  it("give a server named by hand a reference no serverId looks like, and the panel's own server its own", () => {
    expect(serverRefShown("  ")).toBe(PANEL_SERVER);
    expect(serverNameIn(serverRefShown(" north "))).toBe("north");
    expect(serverNameIn(PANEL_SERVER)).toBeUndefined();
    // A server known by its name only never reaches Dokploy as an identifier.
    expect(() => serverIdOf(serverRefShown("north"))).toThrow(/by its name only/u);
  });
});

describe("names and marks", () => {
  it("cuts an appName so that Dokploy's suffix keeps it within Docker's 63 characters", () => {
    const long = `pitrus-restore-${"a".repeat(48)}`;
    expect(long).toHaveLength(63);
    expect(appNameFor(long).length + "-abc123".length).toBeLessThanOrEqual(63);
    expect(appNameFor("pitrus-agent-a1")).toBe("pitrus-agent-a1");
    expect(appNameFor(`pitrus-${"b".repeat(48)}-c`)).not.toMatch(/-$/u);
  });

  it("tells a database Pitrus created and started from one it did not", () => {
    expect(createdByPitrus(CREATED_MARK)).toBe(true);
    expect(createdByPitrus("a user's database")).toBe(false);
    expect(createdByPitrus(undefined)).toBe(false);
    expect(startedByPitrus(CREATED_MARK)).toBe(false);
    expect(startedByPitrus(`${CREATED_MARK} ${STARTED_MARK}`)).toBe(true);
    expect(startedByPitrus(STARTED_MARK)).toBe(false);
  });

  it("writes and reads the reference of a PostgreSQL service", () => {
    expect(postgresIdOf(postgresRef("Ab-1_x"))).toBe("Ab-1_x");
  });
});
