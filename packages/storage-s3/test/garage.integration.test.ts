// The adapter against Garage in Docker.

import { afterAll, beforeAll, describe, inject } from "vitest";

import type { S3StorageOptions } from "../src/index.js";
import { type Garage, startGarage } from "./garage.js";
import { RUN_LABEL, TEST_LABEL } from "./global-setup.js";
import { storageSuite } from "./suite.js";

let garage: Garage | undefined;

beforeAll(async () => {
  garage = await startGarage({ [TEST_LABEL]: "storage-s3", [RUN_LABEL]: inject("pitrusTestRun") });
});

afterAll(async () => {
  await garage?.container.stop({ remove: true, removeVolumes: true });
});

describe("S3ObjectStorage on Garage", () => {
  storageSuite({
    options: (): S3StorageOptions => {
      if (garage === undefined) throw new Error("Garage did not start.");
      return {
        endpoint: garage.endpoint,
        region: garage.region,
        bucket: garage.bucket,
        accessKey: garage.accessKey,
        secretKey: garage.secretKey,
        prefix: "installation/",
      };
    },
  });
});
