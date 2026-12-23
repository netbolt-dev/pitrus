// Looks at the prototype from the outside: each database's log (replication
// commands, recovery, errors) and the last lines of every compose container.
// Read-only: every route used here needs only read access to the services.
// Usage: pnpm check [number of lines per container, 12 by default]

import { DokployClient } from "./dokploy/client.js";
import { isRecord, records } from "./lib/json.js";
import { readEnvironment } from "./lib/prototype.js";
import { loadSettings } from "./lib/settings.js";

const { url, apiKey } = loadSettings();
const dokploy = new DokployClient(url.toString(), apiKey);
const tail = Number(process.argv[2] ?? 12);

const lines = (logs: unknown): string[] =>
  (typeof logs === "string" ? logs : JSON.stringify(logs ?? "")).split("\n").filter(Boolean);

const { details } = await readEnvironment(dokploy);

const NOTABLE = /IDENTIFY_SYSTEM|START_REPLICATION|BASE_BACKUP|UPLOAD_MANIFEST|recovery|FATAL|ERROR|PANIC|ready to accept/;
for (const postgres of records(details.postgres)) {
  const postgresId = String(postgres.postgresId);
  const logs = lines(await dokploy.get("/postgres.readLogs", { postgresId, tail: 1000 }));
  const notable = logs.filter((line) => NOTABLE.test(line) && !line.includes("STATEMENT:"));
  console.log(`\n${String(postgres.name)} (${String(postgres.applicationStatus)}), ${logs.length} log lines read:`);
  for (const line of notable.slice(-tail)) console.log(`  ${line.trim()}`);
}

for (const summary of records(details.compose)) {
  // environment.one leaves appName out of its compose entries: read it from compose.one.
  const compose = await dokploy.get("/compose.one", { composeId: String(summary.composeId) });
  if (!isRecord(compose)) continue;
  const appName = String(compose.appName);
  const containers = records(
    await dokploy.get("/docker.getContainersByAppNameMatch", { appName, appType: "docker-compose" }),
  );
  for (const container of containers) {
    const containerId = String(container.containerId);
    const logs = lines(
      await dokploy.get("/compose.readLogs", { composeId: String(compose.composeId), containerId, tail }),
    );
    console.log(`\n${String(container.name)} (${String(container.state)}):`);
    for (const line of logs) console.log(`  ${line.trim()}`);
  }
}
