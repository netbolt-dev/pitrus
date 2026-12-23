import { describe, expect, it } from "vitest";

import { engine } from "../backup/chains.test-support.js";
import type { CopyContext, Engine } from "../seams/engine.js";
import { Secret } from "../seams/values.js";
import type { DatabaseDetails, DatabaseRef, ServerRef } from "../seams/platform.js";
import { restoreRefusal } from "./readiness.js";

const READABLE = engine.renderSettings([{ name: "wal_level", value: "replica" }], "arguments");

function database(given: Partial<DatabaseDetails> = {}): DatabaseDetails {
  return {
    ref: "db-1" as DatabaseRef,
    name: "orders",
    engine: engine.name,
    image: "fake:1",
    server: "local" as ServerRef,
    place: ["shop", "production"],
    host: "orders-db",
    port: 5432,
    mainUser: "owner",
    mainPassword: Secret.of("main password"),
    startup: READABLE,
    files: [],
    dataVolumes: ["orders-data"],
    dataPath: "/data",
    status: "running",
    onPlatformNetwork: true,
    ...given,
  };
}

describe("whether a database can still be restored", () => {
  it("is so while the engine reads its start-up and it joins the platform's network", () => {
    expect(restoreRefusal(engine, database())).toBeUndefined();
    const unknownNetwork: { onPlatformNetwork?: boolean } & Omit<DatabaseDetails, "onPlatformNetwork"> = database();
    delete unknownNetwork.onPlatformNetwork;
    expect(restoreRefusal(engine, unknownNetwork)).toBeUndefined();
  });

  it("is refused once the platform starts it in a way the engine cannot read or neutralize", () => {
    if (READABLE.channel !== "arguments") throw new Error("The fake engine renders arguments.");
    const changed = database({ startup: { ...READABLE, command: ["their-own-wrapper"] } });

    expect(restoreRefusal(engine, changed)).toBe("unreadable-startup");
  });

  it("is refused once the platform runs it on an image whose entry point the engine does not know", () => {
    expect(restoreRefusal(engine, database({ image: "their-own-image:1" }))).toBe("unreadable-startup");
  });

  it("reads the start-up as a restore creates the copy: with the original's image and data folder", () => {
    const seen: CopyContext[] = [];
    const spy: Engine = Object.create(engine) as Engine;
    spy.restoredStartup = (original, copy) => {
      seen.push(copy);
      return engine.restoredStartup(original, copy);
    };

    expect(restoreRefusal(spy, database({ image: "fake:2", dataPath: "/var/lib/fake" }))).toBeUndefined();
    expect(seen).toEqual([{ image: "fake:2", dataPath: "/var/lib/fake" }]);
  });

  it("is refused once it no longer joins the platform's network", () => {
    expect(restoreRefusal(engine, database({ onPlatformNetwork: false }))).toBe("detached");
  });
});
