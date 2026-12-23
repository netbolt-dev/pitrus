// The large database of the trials (docs/adr/0030): one PostgreSQL 18 database of the person's, `shared-large-pg18`,
// shared between steps and kept, generated in the server by a job on its own image from a fixed seed. Its size follows
// the free space of the test server.
//
// The member does not keep it: at the end of every run of these tools, the global setup gives the member back the
// services it had before the run, so a run of `large-database` takes the database it gave away again, and a run of any
// other tool that started before the database was given takes it away too. A trial that uses the database gives it to
// the member first (`ensureLargeDatabase`), never assuming it from an earlier run.

import type { LiveClient } from "./access.js";
import { runOnce } from "./compose.js";
import { requireLiveServer } from "./server.js";
import { databasePassword, grantServices, postgresImage } from "./databases.js";
import { type Json, record, records, servicesOf, text, waitFor } from "./dokploy.js";
import { LARGE_DATABASE_SQL, LARGE_MARKER } from "./large-database-sql.js";

/** The name of the large database: `shared-`, kept between steps and left out of the comparison of inventories. */
export const LARGE_DATABASE_NAME = "shared-large-pg18";

/** Its version of PostgreSQL. */
export const LARGE_DATABASE_VERSION = 18;

/** The seed of its rows: the same database on every run. */
export const LARGE_DATABASE_SEED = 20_261_220;

/** The database it is generated in, and its main account. */
export const LARGE_DATABASE_DATABASE = "app";

const GIB = 2 ** 30;
const MIB = 2 ** 20;

/** The rule of its size, decided on 2026-12-20. */
export const LARGE_DATABASE_RULE = {
  /** At most 10 GiB. */
  maxBytes: 10 * GIB,
  /** At least 5 GiB, or no large database. */
  minBytes: 5 * GIB,
  /** Left free on the server, whatever the trials take. */
  marginBytes: 20e9,
  /** The peak of a trial is about four times the database: original, restored copy, copy back, log and work. */
  peakFactor: 4,
} as const;

/**
 * The size of the large database for the space free on the server: min(10 GiB, (free - 20 GB) / 4), rounded down to
 * a mebibyte, and 5 GiB at least.
 *
 * @throws {Error} If the server cannot hold 5 GiB under the rule.
 */
export function largeDatabaseTarget(availableBytes: number): number {
  const { maxBytes, minBytes, marginBytes, peakFactor } = LARGE_DATABASE_RULE;
  const fits = Math.floor((availableBytes - marginBytes) / peakFactor / MIB) * MIB;
  const target = Math.min(maxBytes, fits);
  if (target < minBytes) {
    const needed = minBytes * peakFactor + marginBytes;
    throw new Error(
      `The test server has ${gigabytes(availableBytes)} free, and a large database of 5 GiB needs ` +
        `${gigabytes(needed)}: free some space first.`,
    );
  }
  return target;
}

/** Bytes as gigabytes, for a person. */
export const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

/** What the generator's job needs: where the database is, and what to generate. */
export interface GeneratorJob {
  readonly image: string;
  readonly host: string;
  readonly account: string;
  readonly database: string;
  readonly targetBytes: number;
  readonly seed: number;
}

/**
 * The compose file of the generator's job, on the database's image, on Dokploy's network. Its SQL travels in the file
 * (`configs`), the main password in the service's environment (`PGPASSWORD`, Dokploy's `env`), never in the file.
 */
export function generatorCompose(job: GeneratorJob): string {
  for (const [name, value] of [
    ["target", job.targetBytes],
    ["seed", job.seed],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`The generator's ${name} is a whole number.`);
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(job.database)) {
    throw new Error(`"${job.database}" is not a database name the generator takes.`);
  }
  const quoted = (value: string): string => JSON.stringify(value).replaceAll("$", "$$$$");
  // Dokploy says a new database is deployed once its container started, before it accepts connections: the job
  // waits for it, ten minutes at most. A connection that stays quiet for the hour of the day loop is kept alive.
  const script = [
    "waited=0",
    `until pg_isready -q -t 5 -d ${job.database}; do`,
    '  if [ "$waited" -ge 600 ]; then echo "The database does not answer." >&2; exit 1; fi',
    "  sleep 5",
    "  waited=$((waited + 5))",
    "done",
    `exec psql -X -v target=${String(job.targetBytes)} -v seed=${String(job.seed)} -f /pitrus/generate.sql ` +
      `-d "dbname=${job.database} keepalives_idle=60 keepalives_interval=10"`,
  ].join("\n");
  return [
    "configs:",
    "  pitrus-generate:",
    `    content: ${quoted(LARGE_DATABASE_SQL)}`,
    "services:",
    "  generate:",
    `    image: ${quoted(job.image)}`,
    '    restart: "no"',
    `    entrypoint: ["sh", "-c", ${quoted(script)}]`,
    "    configs:",
    "      - source: pitrus-generate",
    "        target: /pitrus/generate.sql",
    "    environment:",
    `      PGHOST: ${quoted(job.host)}`,
    `      PGUSER: ${quoted(job.account)}`,
    '      PGPASSWORD: "${PGPASSWORD}"',
    "      PGAPPNAME: pitrus-generator",
    "    networks: [dokploy-network]",
    "networks:",
    "  dokploy-network:",
    "    external: true",
    "",
  ].join("\n");
}

/** What the generator says once it is done. */
export interface GeneratorReport {
  readonly bytes: number;
  readonly targetBytes: number;
  readonly days: number;
  readonly seed: number;
  readonly relations: number;
}

/** Reads the generator's last report among the lines of its job; none if it printed none. */
export function parseGeneratorReport(lines: readonly string[]): GeneratorReport | undefined {
  const pattern = new RegExp(
    `^${LARGE_MARKER} bytes=(\\d+) target=(\\d+) days=(\\d+) seed=(\\d+) relations=(\\d+)$`,
    "u",
  );
  let report: GeneratorReport | undefined;
  for (const line of lines) {
    const match = pattern.exec(line.trim());
    if (match === null) continue;
    const [bytes, targetBytes, days, seed, relations] = match.slice(1).map(Number);
    if (
      bytes !== undefined &&
      targetBytes !== undefined &&
      days !== undefined &&
      seed !== undefined &&
      relations !== undefined
    ) {
      report = { bytes, targetBytes, days, seed, relations };
    }
  }
  return report;
}

/** The large database where the owner sees it, if it exists. */
export async function findLargeDatabase(owner: LiveClient, environmentId: string): Promise<Json | undefined> {
  return (await servicesOf(owner, environmentId, "postgres")).find(
    (database) => text(database, "name") === LARGE_DATABASE_NAME,
  );
}

/**
 * The large database, created if it is not there with the owner's key, as the person's own database, and deployed;
 * given to the member in any case, whose other access (the prototype's project among it) is kept. Returns its
 * `postgresId`.
 */
export async function ensureLargeDatabase(
  owner: LiveClient,
  member: LiveClient,
  environmentId: string,
): Promise<string> {
  const found = await findLargeDatabase(owner, environmentId);
  let postgresId: string;
  if (found === undefined) {
    // Kept on Dokploy's own server between the steps that share it (docs/adr/0030).
    requireLiveServer(undefined, `The database ${LARGE_DATABASE_NAME}`);
    const created = record(
      await owner.post("postgres.create", {
        name: LARGE_DATABASE_NAME,
        appName: LARGE_DATABASE_NAME,
        databaseName: LARGE_DATABASE_DATABASE,
        databaseUser: LARGE_DATABASE_DATABASE,
        databasePassword: databasePassword(),
        dockerImage: postgresImage(LARGE_DATABASE_VERSION),
        environmentId,
        description: "Pitrus trials: the large database shared between steps (docs/adr/0030), kept",
      }),
      "database",
    );
    postgresId = text(created, "postgresId");
  } else {
    postgresId = text(found, "postgresId");
  }
  await grantServices(owner, member, [postgresId]);
  const database = record(await owner.get("postgres.one", { postgresId }), "database");
  if (database.applicationStatus !== "done") {
    await owner.post("postgres.deploy", { postgresId }, 900_000);
    await waitFor(
      `${LARGE_DATABASE_NAME} to run`,
      async () => {
        const current = record(await owner.get("postgres.one", { postgresId }), "database");
        return current.applicationStatus === "done" ? true : undefined;
      },
      { timeoutMs: 900_000, everyMs: 5_000 },
    );
  }
  return postgresId;
}

/** The data volume of a database, as Dokploy lists its mounts. */
export function dataVolume(database: Json): string {
  const volume = records(database.mounts).find((mount) => mount.type === "volume");
  if (volume === undefined) throw new Error(`Dokploy lists no data volume for ${text(database, "name")}.`);
  return text(volume, "volumeName");
}

/**
 * Generates the large database to its target, or goes on with a generation an earlier run left: the database keeps
 * the target and the seed it started with. Its main password, read with the owner's key, reaches the job through its
 * environment only. The job, run with the member's key, is deleted after, even after a failure.
 */
export async function generateLargeDatabase(
  owner: LiveClient,
  member: LiveClient,
  place: { readonly environmentId: string; readonly postgresId: string; readonly jobName: string },
  targetBytes: number,
): Promise<GeneratorReport> {
  const database = record(await owner.get("postgres.one", { postgresId: place.postgresId }), "database");
  const lines = await runOnce(member, {
    environmentId: place.environmentId,
    name: place.jobName,
    description: "Pitrus trials: generates the large database shared between steps, deleted after",
    composeFile: generatorCompose({
      image: text(database, "dockerImage"),
      host: text(database, "appName"),
      account: text(database, "databaseUser"),
      database: text(database, "databaseName"),
      targetBytes,
      seed: LARGE_DATABASE_SEED,
    }),
    env: `PGPASSWORD=${JSON.stringify(text(database, "databasePassword"))}`,
    container: "generate",
    timeoutMs: 4 * 3_600_000,
  });
  const report = parseGeneratorReport(lines);
  if (report === undefined) {
    throw new Error(`The generator printed no report:\n${lines.slice(-20).join("\n")}`);
  }
  return report;
}
