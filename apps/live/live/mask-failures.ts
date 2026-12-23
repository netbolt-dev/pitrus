// Set up before every file of the tools: the errors of a failed test are masked before the reporter prints them, so
// that the page Playwright joins to a failure names neither the test Dokploy, nor the bucket, nor a key
// (src/masking.ts).
import { beforeEach } from "vitest";

import { readTestAccess } from "../src/access.js";
import { accessMasks, maskDeep } from "../src/masking.js";

const masks = accessMasks(readTestAccess());

beforeEach(({ onTestFailed }) => {
  onTestFailed(({ task }) => {
    maskDeep(task.result?.errors ?? [], masks);
  });
});
