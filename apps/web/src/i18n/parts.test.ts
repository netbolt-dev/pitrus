import { describe, expect, it } from "vitest";

import { MARK, splitParts } from "./parts.js";

const slot = (name: string) => `${MARK}${name}${MARK}`;

describe("the pieces of a text with components", () => {
  it("puts each placeholder where the translation places it", () => {
    expect(splitParts(`Add ${slot("variable")} to the environment.`)).toEqual([
      { text: "Add " },
      { slot: "variable" },
      { text: " to the environment." },
    ]);
    expect(splitParts(`${slot("name")} : tapez-le pour confirmer.`)).toEqual([
      { slot: "name" },
      { text: " : tapez-le pour confirmer." },
    ]);
  });

  it("keeps two placeholders side by side, and a text without one whole", () => {
    expect(splitParts(`${slot("a")}${slot("b")}`)).toEqual([{ slot: "a" }, { slot: "b" }]);
    expect(splitParts("Nothing to fill.")).toEqual([{ text: "Nothing to fill." }]);
  });
});
