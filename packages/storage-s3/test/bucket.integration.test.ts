// The adapter against a real bucket, run on demand: with PITRUS_TEST_S3_ENV, the path of a file of variables that
// holds the bucket's access under the names WALBACK_S3_BUCKET, WALBACK_S3_ENDPOINT, WALBACK_S3_REGION,
// WALBACK_S3_ACCESS_KEY and WALBACK_S3_SECRET_KEY, and optionally WALBACK_S3_PATH_STYLE (default true). Skipped
// without it. Everything is written under `pitrus-v1/s09/<run>/` and deleted at the end. No value is printed.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Secret } from "@pitrus/core";
import { afterAll, describe, expect } from "vitest";

import type { S3StorageOptions } from "../src/index.js";
import { emptyPrefix, storageSuite } from "./suite.js";

function readVariables(path: string): Map<string, string> {
  const variables = new Map<string, string>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      variables.set(match[1], match[2].replace(/^(['"])(.*)\1$/u, "$2"));
    }
  }
  return variables;
}

const file = process.env.PITRUS_TEST_S3_ENV;
const run = randomUUID();

function options(): S3StorageOptions {
  if (file === undefined) throw new Error("No file of variables.");
  const variables = readVariables(file);
  const required = (name: string): string => {
    const value = variables.get(name);
    if (value === undefined || value === "") throw new Error(`The file of variables lacks ${name}.`);
    return value;
  };
  return {
    endpoint: required("WALBACK_S3_ENDPOINT"),
    region: required("WALBACK_S3_REGION"),
    bucket: required("WALBACK_S3_BUCKET"),
    accessKey: Secret.of(required("WALBACK_S3_ACCESS_KEY")),
    secretKey: Secret.of(required("WALBACK_S3_SECRET_KEY")),
    pathStyle: variables.get("WALBACK_S3_PATH_STYLE") !== "false",
    prefix: `pitrus-v1/s09/${run}/`,
  };
}

describe.skipIf(file === undefined)("S3ObjectStorage on the test bucket", () => {
  afterAll(async () => {
    await emptyPrefix(options());
    expect(await emptyPrefix(options())).toBe(0);
  });

  storageSuite({ options });
});
