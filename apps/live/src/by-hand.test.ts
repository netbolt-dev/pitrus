import { describe, expect, it } from "vitest";

import { PANEL_SERVER } from "@pitrus/platform-dokploy";

import { composeTasks, factsOf } from "./by-hand.js";

describe("composeTasks", () => {
  it("reads the services of a compose file, not its volumes or networks", () => {
    const composeFile = [
      "services:",
      "  check:",
      "    image: postgres:17",
      "    volumes:",
      "      - data:/var/lib/postgresql/data",
      "  version:",
      "    image: postgres:17",
      "volumes:",
      "  data:",
      "    external: true",
      "networks:",
      "  dokploy-network:",
      "    external: true",
    ].join("\n");
    expect(composeTasks(composeFile)).toEqual(["check", "version"]);
  });

  it("reads nothing from a file without services", () => {
    expect(composeTasks("volumes:\n  data:\n")).toEqual([]);
  });
});

describe("factsOf", () => {
  const database = { postgresId: "p1", dockerImage: "postgres:17", appName: "copy-abc", mounts: [] };

  it("names a database and its server by the adapter's references", () => {
    expect(factsOf(database)).toMatchObject({ ref: "postgres:p1", database: "postgres:p1", server: PANEL_SERVER });
    expect(factsOf({ ...database, serverId: "s1" }).server).toBe("s1");
  });
});
