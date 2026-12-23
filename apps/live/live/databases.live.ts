// `pnpm --filter @pitrus/live databases`: creates two test databases with the owner's key, PostgreSQL 15 and 19,
// gives them to the member, checks that the member sees them running, and leaves the global setup to empty their
// volumes and delete them. With PITRUS_LIVE_SERVER, on that remote server.
import { expect, it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { createDatabase } from "../src/databases.js";
import { record, testEnvironment, waitFor } from "../src/dokploy.js";
import { liveServer } from "../src/server.js";
import { stepPrefix } from "../src/step.js";

it("creates test databases and gives them to the member", async () => {
  const access = readTestAccess();
  const owner = ownerClient(access);
  const member = memberClient(access);
  const environmentId = await testEnvironment(member);
  const serverId = await liveServer(owner, member);
  for (const version of [15, 19]) {
    const postgresId = await createDatabase(owner, member, {
      environmentId,
      ...(serverId === undefined ? {} : { serverId }),
      name: `${stepPrefix()}db-${String(version)}`,
      version,
    });
    const status = await waitFor(
      `the database of PostgreSQL ${String(version)} to run`,
      async () => {
        const database = record(await member.get("postgres.one", { postgresId }), "database");
        return database.applicationStatus === "done" ? database.applicationStatus : undefined;
      },
      { timeoutMs: 600_000 },
    );
    expect(status).toBe("done");
    const database = record(await member.get("postgres.one", { postgresId }), "database");
    expect(database.serverId ?? undefined).toBe(serverId);
  }
});
