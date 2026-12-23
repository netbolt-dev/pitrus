// The SQL runner of the trials on the test Dokploy (S27): one service that stays for the whole
// trial, on the agent's image, on dokploy-network, never exposed, instead of a job deployed for each query. It reads
// requests from a folder of the test bucket, the run's own (`requests/<id>.json`), runs each query with psql in its
// database, writes the answers beside them (`answers/<id>.json`), then deletes the request. The main passwords of the
// databases come from its environment, `PITRUS_SQL_PASSWORD_<n>`; a request names a password by its number only, and
// holds no secret. Plain JavaScript, run by Node.js from the agent's folder (/app), whose packages it imports:
//   PITRUS_SQL_RUNNER=serve node /app/pitrus-sql-runner.mjs
import { execFile } from "node:child_process";

import { readObjectBytes, Secret } from "@pitrus/core";
import { S3ObjectStorage } from "@pitrus/storage-s3";

/** The marker of the lines the runner prints. */
export const MARKER = "pitrus-sql-runner";

/** The largest request the runner reads. */
const MAX_REQUEST = 1024 * 1024;

/** How long a query waits for its database to accept connections, as the job of one query did. */
const READY_MS = 180_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a program, and gives its exit code and outputs; never throws. */
function program(file, args, env) {
  return new Promise((resolve) => {
    execFile(file, args, { env, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * Runs one query with psql, through the database's main account, once it accepts connections. Gives its output on
 * one line, as the job of one query did, or fails with the end of psql's errors, which hold no password; `answer`
 * then gives an empty output for it, as that job did.
 */
export async function runQuery(query, password, run = program, wait = sleep) {
  const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", PGPASSWORD: password };
  const target = ["-h", query.host, "-U", query.user, "-d", "app"];
  for (let waited = 0; ; waited += 1000) {
    const ready = await run("pg_isready", ["-q", ...target], env);
    if (ready.code === 0 || waited >= READY_MS) break;
    await wait(1000);
  }
  const result = await run("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", ...target, "-c", query.sql], env);
  if (result.code !== 0) throw new Error(`psql ended ${String(result.code)}: ${result.stderr.trim().slice(-1000)}`);
  return result.stdout.split("\n").join(" ").trim();
}

/**
 * Answers one request: each query's output, in order, empty for a query that failed, as the job of one query gave it,
 * with the failures named apart; or an error, for a request the runner cannot serve.
 */
export async function answer(request, passwords, query = runQuery) {
  const outputs = [];
  const failures = [];
  for (const item of request.queries) {
    const password = passwords.get(item.password);
    if (password === undefined) {
      return { id: request.id, error: `No password ${String(item.password)} was given to the runner.` };
    }
    try {
      outputs.push(await query(item, password));
    } catch (error) {
      outputs.push("");
      failures.push(`${item.host}: ${error instanceof Error ? error.message : "the query failed"}`);
    }
  }
  return { id: request.id, outputs, failures };
}

/**
 * Serves the requests of a storage until `stop` says so: lists the requests, answers each, writes its answer, then
 * deletes it. Waits `pollMs` between two listings that found nothing.
 */
export async function serve(storage, passwords, options = {}) {
  const pollMs = options.pollMs ?? 1000;
  const stop = options.stop ?? (() => false);
  const query = options.query ?? runQuery;
  const log = options.log ?? ((line) => process.stdout.write(`${line}\n`));
  log(`${MARKER} ready, ${String(passwords.size)} password(s)`);
  while (!stop()) {
    const keys = [];
    try {
      for await (const key of storage.list("requests/")) keys.push(key);
      for (const key of keys) {
        const bytes = await readObjectBytes(storage, key, MAX_REQUEST);
        if (bytes === undefined) continue;
        let request;
        try {
          request = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          request = { id: key.slice("requests/".length).replace(/\.json$/u, ""), queries: undefined };
        }
        const answered = Array.isArray(request.queries)
          ? await answer(request, passwords, query)
          : { id: request.id, error: "The request is not one the runner reads." };
        await storage.put(`answers/${String(request.id)}.json`, new TextEncoder().encode(JSON.stringify(answered)));
        await storage.delete(key);
        const failed = answered.error !== undefined || (answered.failures ?? []).length > 0;
        log(`${MARKER} answered ${String(request.id)}${failed ? ", with an error" : ""}`);
      }
    } catch (error) {
      // The bucket did not answer: the next listing tries again.
      log(`${MARKER} could not serve: ${error instanceof Error ? error.name : "an error"}`);
    }
    if (keys.length === 0) await sleep(pollMs);
  }
}

/** The passwords the environment gives, by number. */
export function passwordsOf(environment) {
  const passwords = new Map();
  for (const [name, value] of Object.entries(environment)) {
    const match = /^PITRUS_SQL_PASSWORD_(\d+)$/u.exec(name);
    if (match !== null && typeof value === "string") passwords.set(Number(match[1]), value);
  }
  return passwords;
}

if (process.env.PITRUS_SQL_RUNNER === "serve") {
  const environment = process.env;
  const storage = new S3ObjectStorage({
    endpoint: environment.PITRUS_S3_ENDPOINT ?? "",
    region: environment.PITRUS_S3_REGION ?? "",
    bucket: environment.PITRUS_S3_BUCKET ?? "",
    prefix: environment.PITRUS_S3_PREFIX ?? "",
    accessKey: Secret.of(environment.PITRUS_S3_ACCESS_KEY ?? ""),
    secretKey: Secret.of(environment.PITRUS_S3_SECRET_KEY ?? ""),
    pathStyle: true,
  });
  await serve(storage, passwordsOf(environment));
}
