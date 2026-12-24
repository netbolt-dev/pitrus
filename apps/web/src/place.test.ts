import { describe, expect, it } from "vitest";

import { placeText, tellApart } from "./place.js";

const database = (id: string, name: string, place: string[], host = id) => ({ id, name, place, host });

describe("the place of a database", () => {
  it("is what the platform shows, or its host name until Pitrus read it", () => {
    expect(placeText({ place: ["Shop", "production"], host: "database-a" })).toBe("Shop / production");
    expect(placeText({ place: [], host: "database-a" })).toBe("database-a");
    expect(placeText({ place: [], host: null })).toBe("");
  });

  it("follows the name in a sentence only when another database has the same name", () => {
    const apart = tellApart([
      database("a", "database", ["Shop", "production"]),
      database("b", "database", ["Blog", "production"]),
      database("c", "analytics", ["Blog", "production"]),
      database("d", "database", []),
    ]);
    expect([...apart.values()].map(({ label }) => label)).toEqual([
      "database (Shop / production)",
      "database (Blog / production)",
      "analytics",
      "database (d)",
    ]);
    expect(apart.get("c")?.place).toBe("Blog / production");
  });

  it("adds the host name when the same place holds two databases of the same name", () => {
    const apart = tellApart([
      database("a", "database", ["Shop", "production"]),
      database("b", "database", ["Shop", "production"]),
    ]);
    expect(apart.get("a")).toEqual({
      place: "Shop / production (a)",
      label: "database (Shop / production (a))",
    });
  });

  it("tells apart two databases that share a host name, in two places", () => {
    const apart = tellApart([
      database("a", "database", ["Shop", "production"], "database"),
      database("b", "database", ["Blog", "production"], "database"),
    ]);
    expect([...apart.values()].map(({ label }) => label)).toEqual([
      "database (Shop / production)",
      "database (Blog / production)",
    ]);
  });

  it("takes a database protected again for one database", () => {
    const apart = tellApart([
      database("before", "database", ["Shop", "production"], "database-a"),
      database("now", "database", ["Shop", "production"], "database-a"),
    ]);
    expect([...apart.values()].map(({ label }) => label)).toEqual(["database", "database"]);
  });
});
