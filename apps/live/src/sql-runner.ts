// The SQL runner of a trial (runner/sql-runner.mjs): deployed once, on the agent's image, beside the person's
// databases, it answers each query in seconds where a job deployed for each took most of a minute. The trial writes a
// request to the runner's folder of the run's bucket folder and reads the answer there; the main passwords reach the
// runner through its environment in Dokploy, never through the bucket.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { type ObjectStorage, readObjectBytes } from "@pitrus/core";

import type { LiveClient, TestBucket } from "./access.js";
import { type ComposeService, deleteCompose, deployCompose, onServer } from "./compose.js";
import { isRecord, sleep } from "./dokploy.js";

/** The script the runner runs. */
export const RUNNER_SCRIPT = readFileSync(new URL("../runner/sql-runner.mjs", import.meta.url), "utf8");

/** Where the script goes in the container: in the agent's folder, whose packages it imports. */
const SCRIPT_PATH = "/app/pitrus-sql-runner.mjs";

/** One query: where it runs, and which of the runner's passwords opens it. */
export interface RunnerQuery {
  readonly host: string;
  readonly user: string;
  readonly password: number;
  readonly sql: string;
}

/** The compose file of a runner, its passwords and the bucket's keys in its environment only. */
export function runnerComposeFile(image: string, passwords: number): string {
  const variables = [
    "PITRUS_S3_ENDPOINT",
    "PITRUS_S3_REGION",
    "PITRUS_S3_BUCKET",
    "PITRUS_S3_PREFIX",
    "PITRUS_S3_ACCESS_KEY",
    "PITRUS_S3_SECRET_KEY",
    ...Array.from({ length: passwords }, (_, index) => `PITRUS_SQL_PASSWORD_${String(index)}`),
  ];
  return [
    "services:",
    "  runner:",
    `    image: ${JSON.stringify(image)}`,
    "    restart: unless-stopped",
    `    command: ["node", "${SCRIPT_PATH}"]`,
    "    environment:",
    '      PITRUS_SQL_RUNNER: "serve"',
    ...variables.map((name) => `      ${name}: "\${${name}}"`),
    "    configs:",
    "      - source: runner",
    `        target: ${SCRIPT_PATH}`,
    "    networks: [dokploy-network]",
    "configs:",
    "  runner:",
    // Compose interpolates `${...}` in the whole file: `$$` keeps the script's own dollars.
    `    content: ${JSON.stringify(RUNNER_SCRIPT.replaceAll("$", "$$$$"))}`,
    "networks:",
    "  dokploy-network:",
    "    external: true",
    "",
  ].join("\n");
}

/**
 * Reads a runner's answer: the outputs, in order, an empty one for a query that failed, as a job gave it; or its
 * error. `failed` is told of each failure.
 */
export function parseAnswer(
  bytes: Uint8Array,
  queries: number,
  failed: (failure: string) => void = () => undefined,
): string[] {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isRecord(parsed)) throw new Error("The SQL runner gave an answer it should not.");
  if (typeof parsed.error === "string") throw new Error(`The SQL runner: ${parsed.error}`);
  const outputs = parsed.outputs;
  if (!Array.isArray(outputs) || outputs.length !== queries || !outputs.every((item) => typeof item === "string")) {
    throw new Error("The SQL runner gave an answer it should not.");
  }
  if (Array.isArray(parsed.failures)) {
    for (const failure of parsed.failures) if (typeof failure === "string") failed(failure);
  }
  return outputs;
}

export class SqlRunner {
  private constructor(
    readonly service: ComposeService,
    readonly storage: ObjectStorage,
    readonly member: LiveClient,
    /** The trial's journal, which the search for secrets covers. */
    readonly log: (line: string) => void,
  ) {}

  /**
   * Deploys a runner with the given passwords, numbered in order, and waits until it answers a first request. Its
   * folder of the bucket is `folder`, within the run's.
   */
  static async deploy(
    member: LiveClient,
    place: {
      readonly environmentId: string;
      /** The databases' server, whose `dokploy-network` reaches them; the panel's own without one. */
      readonly serverId?: string;
      readonly name: string;
      readonly image: string;
      readonly bucket: TestBucket;
      readonly folder: string;
      readonly storage: ObjectStorage;
      readonly passwords: readonly string[];
      readonly description: string;
      /** The trial's journal, where the failures of its queries go. */
      readonly log: (line: string) => void;
    },
  ): Promise<SqlRunner> {
    const env = [
      `PITRUS_S3_ENDPOINT=${JSON.stringify(place.bucket.endpoint)}`,
      `PITRUS_S3_REGION=${JSON.stringify(place.bucket.region)}`,
      `PITRUS_S3_BUCKET=${JSON.stringify(place.bucket.bucket)}`,
      `PITRUS_S3_PREFIX=${JSON.stringify(place.folder)}`,
      `PITRUS_S3_ACCESS_KEY=${JSON.stringify(place.bucket.accessKey.reveal())}`,
      `PITRUS_S3_SECRET_KEY=${JSON.stringify(place.bucket.secretKey.reveal())}`,
      ...place.passwords.map((password, index) => `PITRUS_SQL_PASSWORD_${String(index)}=${JSON.stringify(password)}`),
    ].join("\n");
    const service = await deployCompose(member, {
      environmentId: place.environmentId,
      ...onServer(place.serverId),
      name: place.name,
      description: place.description,
      composeFile: runnerComposeFile(place.image, place.passwords.length),
      env,
    });
    const runner = new SqlRunner(service, place.storage, member, place.log);
    try {
      await runner.ask([], 300_000);
    } catch (error) {
      await runner.delete().catch(() => undefined);
      throw error;
    }
    return runner;
  }

  /** Runs the queries, in order, and gives their outputs; fails if the runner does not answer within `timeoutMs`. */
  async ask(queries: readonly RunnerQuery[], timeoutMs = 600_000): Promise<string[]> {
    const id = randomBytes(8).toString("hex");
    const answerKey = `answers/${id}.json`;
    await this.storage.put(`requests/${id}.json`, new TextEncoder().encode(JSON.stringify({ id, queries })));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const bytes = await readObjectBytes(this.storage, answerKey, 16 * 1024 * 1024);
      if (bytes !== undefined) {
        await this.storage.delete(answerKey);
        return parseAnswer(bytes, queries.length, (failure) => {
          this.log(`A query of the SQL runner failed, its output left empty: ${failure}`);
        });
      }
      if (Date.now() > deadline) {
        await this.storage.delete(`requests/${id}.json`);
        throw new Error("The SQL runner did not answer in time.");
      }
      await sleep(1_000);
    }
  }

  /** Deletes the runner's service; its folder of the bucket goes with the run's. */
  async delete(): Promise<void> {
    await deleteCompose(this.member, this.service);
  }
}
