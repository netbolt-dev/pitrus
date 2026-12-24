import { ageStreamEncryption } from "@pitrus/core";
import { expect, it } from "vitest";

import { endVisit, forgetVisitCodes, keepForVisit, visitAccountKey, visitCodes } from "./first-visit.js";

it("hands the codes to the rescue file and the key to the last page, then forgets both", async () => {
  const { privateKey } = await ageStreamEncryption.generateKeyPair();
  expect(visitCodes()).toBeUndefined();
  keepForVisit({ recoveryCodes: ["one", "two"], accountKey: privateKey });
  expect(visitCodes()).toEqual(["one", "two"]);
  forgetVisitCodes();
  expect(visitCodes()).toBeUndefined();
  expect(visitAccountKey()?.reveal()).toBe(privateKey.reveal());
  endVisit();
  expect(visitAccountKey()).toBeUndefined();
});
