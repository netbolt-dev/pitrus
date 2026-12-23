// The access to the test Dokploy and to the test bucket: read from the `.env` file of the
// repository's main checkout, never copied, never printed. Every value that grants access is a `Secret`.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Secret } from "@pitrus/core";
import { DokployClient, type Route } from "@pitrus/platform-dokploy";

/** The project every step of the v1 works in, on the test Dokploy. */
export const TEST_PROJECT = "pitrus-v1";

/** The test bucket, under the prefix a step may write. */
export interface TestBucket {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: Secret;
  readonly secretKey: Secret;
}

/** The access to the test Dokploy, and to the test bucket when the `.env` file has it. */
export interface TestAccess {
  readonly url: string;
  /** The key of the instance's owner: prepares the project and the member's access, and stands for the person. */
  readonly owner: Secret;
  /** The key of the member dedicated to Pitrus: what the product uses. */
  readonly member: Secret;
  readonly bucket: TestBucket | undefined;
}

/** The main checkout of the repository, the first path `git worktree list` gives: where the `.env` file is. */
export function mainCheckout(): string {
  const listing = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  const main = /^worktree (.+)$/mu.exec(listing)?.[1];
  if (main === undefined) {
    throw new Error("The main checkout of the repository cannot be found.");
  }
  return main;
}

/** Parses a `.env` file: `NAME=value` per line, the value unquoted. */
export function parseEnvFile(content: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of content.split("\n")) {
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/u.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      values.set(match[1], match[2].replace(/^(['"])(.*)\1$/u, "$2"));
    }
  }
  return values;
}

/** Reads the access from the `.env` file of the main checkout; names a missing variable, never a value. */
export function readTestAccess(): TestAccess {
  const values = parseEnvFile(readFileSync(join(mainCheckout(), ".env"), "utf8"));
  const read = (name: string): string => {
    const value = values.get(name);
    if (value === undefined || value.length === 0) {
      throw new Error(`${name} is missing from the .env file of the main checkout.`);
    }
    return value;
  };
  const bucketNames = ["WALBACK_S3_ENDPOINT", "WALBACK_S3_BUCKET", "WALBACK_S3_ACCESS_KEY", "WALBACK_S3_SECRET_KEY"];
  const bucket = bucketNames.every((name) => (values.get(name) ?? "").length > 0)
    ? {
        endpoint: read("WALBACK_S3_ENDPOINT"),
        region: values.get("WALBACK_S3_REGION") ?? "",
        bucket: read("WALBACK_S3_BUCKET"),
        accessKey: Secret.of(read("WALBACK_S3_ACCESS_KEY")),
        secretKey: Secret.of(read("WALBACK_S3_SECRET_KEY")),
      }
    : undefined;
  return {
    url: read("DOKPLOY_URL"),
    owner: Secret.of(read("DOKPLOY_API_KEY")),
    member: Secret.of(read("DOKPLOY_MEMBER_API_KEY")),
    bucket,
  };
}

/** A client of every route: the tools stand for the person too, and build images through an application. */
export type LiveClient = DokployClient<Route>;

export function memberClient(access: TestAccess): LiveClient {
  return new DokployClient<Route>({ url: access.url, apiKey: access.member });
}

export function ownerClient(access: TestAccess): LiveClient {
  return new DokployClient<Route>({ url: access.url, apiKey: access.owner });
}
