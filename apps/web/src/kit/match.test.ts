import { describe, expect, it } from "vitest";

import { findMatch } from "./match.js";

describe("findMatch", () => {
  it("finds the query ignoring case and accents", () => {
    expect(findMatch("Équipe Postgres", "equipe", "fr")).toEqual({ before: "", match: "Équipe", after: " Postgres" });
    expect(findMatch("orders-prod", "PROD")).toEqual({ before: "orders-", match: "prod", after: "" });
  });

  it("keeps the characters of the label around a match", () => {
    expect(findMatch("café crème", "creme", "fr")).toEqual({ before: "café ", match: "crème", after: "" });
  });

  it("matches every label on an empty query, with nothing highlighted", () => {
    expect(findMatch("billing", "  ")).toEqual({ before: "billing", match: "", after: "" });
  });

  it("returns undefined when the query does not appear", () => {
    expect(findMatch("billing", "orders")).toBeUndefined();
  });
});
