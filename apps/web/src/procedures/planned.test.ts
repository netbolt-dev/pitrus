import { expect, it } from "vitest";

import { startOnArrival, takePlanned } from "./planned.js";

it("starts a procedure once, on the page that follows its confirmation, and no other", () => {
  const next = { name: "orders", ref: "database-orders", version: "18", restoreRiskAccepted: false, keepDays: null };
  startOnArrival("one", { next });
  startOnArrival("two");
  expect(takePlanned("three")).toBeUndefined();
  expect(takePlanned("one")).toEqual({ next });
  // Taken: a page opened again, or reloaded, starts nothing.
  expect(takePlanned("one")).toBeUndefined();
  expect(takePlanned("two")).toEqual({});
});
