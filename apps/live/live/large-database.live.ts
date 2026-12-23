// `pnpm --filter @pitrus/live large-database`: the large database of the trials, `shared-large-pg18` (docs/adr/0030).
// Reads the free space of the test server; creates the database with the owner's key if it is not there, as the
// person's own, and gives it to the member; then generates it, in the server, to the size the free space allows under
// the rule, or goes on with a generation an earlier run left. The database is shared between steps and kept: the
// global setup leaves `shared-` services, deletes the step's jobs, and gives the member back the services it had, so
// a trial that uses the database gives it to the member again (`ensureLargeDatabase`).
import { expect, it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { runOnce } from "../src/compose.js";
import { postgresImage } from "../src/databases.js";
import { testEnvironment } from "../src/dokploy.js";
import {
  ensureLargeDatabase,
  generateLargeDatabase,
  gigabytes,
  LARGE_DATABASE_NAME,
  LARGE_DATABASE_VERSION,
  largeDatabaseTarget,
} from "../src/large-database.js";
import { parseSpaceReport, spaceProbeCompose } from "../src/space.js";
import { stepPrefix } from "../src/step.js";

it(
  "generates the large database of the trials",
  async () => {
    const access = readTestAccess();
    const owner = ownerClient(access);
    const member = memberClient(access);
    const environmentId = await testEnvironment(member);
    const prefix = stepPrefix();

    const probe = parseSpaceReport(
      await runOnce(member, {
        environmentId,
        name: `${prefix}space`,
        description: "Pitrus trials: reads the free space of the server's volumes, deleted after",
        composeFile: spaceProbeCompose({ image: postgresImage(LARGE_DATABASE_VERSION) }),
        container: "probe",
        timeoutMs: 600_000,
      }),
    );
    const free = probe.disk[0]?.availableBytes;
    if (free === undefined) throw new Error("The probe read no free space.");
    // A database already generating keeps the target it started with; this one counts only for a new one.
    const target = largeDatabaseTarget(free);
    console.log(`\n${gigabytes(free)} free on the server: a new large database takes ${gigabytes(target)}.`);

    const postgresId = await ensureLargeDatabase(owner, member, environmentId);
    const started = Date.now();
    const report = await generateLargeDatabase(
      owner,
      member,
      { environmentId, postgresId, jobName: `${prefix}large-generate` },
      target,
    );
    console.log(
      `${LARGE_DATABASE_NAME}: ${gigabytes(report.bytes)} for a target of ${gigabytes(report.targetBytes)}, ` +
        `${String(report.days)} days of activity, ${String(report.relations)} relations, seed ${String(report.seed)}; ` +
        `this run took ${String(Math.round((Date.now() - started) / 60_000))} min.`,
    );
    expect(report.bytes).toBeGreaterThanOrEqual(report.targetBytes);
  },
  5 * 3_600_000,
);
