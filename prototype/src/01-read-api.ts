// Step 1 of the prototype: a read-only survey of what the dedicated member's
// API key can see and read. It changes nothing on the Dokploy instance and
// never prints a secret: for passwords and keys it only says whether the API
// returned one.

import { DokployClient, DokployError } from "./dokploy/client.js";
import { loadSettings } from "./lib/settings.js";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string =>
  value === null || value === undefined || value === "" ? "-" : String(value);
const secret = (value: unknown): string =>
  typeof value === "string" && value.length > 0 ? "returned" : "not returned";

// Booleans and list sizes only: enough to read permissions, never a value.
function flags(value: unknown, prefix = ""): string[] {
  if (!isRecord(value)) return [];
  const lines: string[] = [];
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === "boolean") lines.push(`${prefix}${key}: ${field}`);
    else if (Array.isArray(field)) lines.push(`${prefix}${key}: ${field.length} item(s)`);
    else if (isRecord(field) && prefix === "") lines.push(...flags(field, `${key}.`));
  }
  return lines;
}

// Collects every Postgres service found anywhere in project.all's tree.
function collectPostgres(value: unknown, found: Json[] = []): Json[] {
  if (Array.isArray(value)) {
    for (const item of value) collectPostgres(item, found);
  } else if (isRecord(value)) {
    for (const [key, field] of Object.entries(value)) {
      if (key === "postgres" && Array.isArray(field)) {
        found.push(...field.filter(isRecord).filter((item) => "postgresId" in item));
      } else {
        collectPostgres(field, found);
      }
    }
  }
  return found;
}

async function attempt<T>(label: string, call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof DokployError) {
      console.log(`  ${label}: refused (HTTP ${error.status}) ${error.message}`);
      return undefined;
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const { url, apiKey } = loadSettings();
  const dokploy = new DokployClient(url.toString(), apiKey);

  console.log("Dokploy version");
  const version = await attempt("settings.getDokployVersion", () =>
    dokploy.get("/settings.getDokployVersion"),
  );
  console.log(`  instance: ${text(version)}, types generated from: ${process.env.DOKPLOY_REF ?? "v0.31.12"}`);

  console.log("\nThis key's user and permissions");
  const user = await attempt("user.get", () => dokploy.get("/user.get"));
  if (isRecord(user)) console.log(`  role: ${text(user.role)}`);
  for (const line of flags(user)) console.log(`  ${line}`);
  const permissions = await attempt("user.getPermissions", () => dokploy.get("/user.getPermissions"));
  for (const line of flags(permissions)) console.log(`  permissions.${line}`);

  console.log("\nServers");
  const servers = asArray(await attempt("server.all", () => dokploy.get("/server.all")));
  if (servers.length === 0) console.log("  none besides the Dokploy server itself");
  for (const server of servers.filter(isRecord)) {
    console.log(`  ${text(server.name)} (${text(server.serverId)}), status ${text(server.serverStatus)}`);
  }

  console.log("\nProjects");
  const projects = await attempt("project.all", () => dokploy.get("/project.all"));
  for (const project of asArray(projects).filter(isRecord)) {
    const environments = asArray(project.environments).filter(isRecord);
    console.log(`  ${text(project.name)}: ${environments.length} environment(s)`);
    for (const environment of environments) {
      console.log(`    ${text(environment.name)}: ${flags(environment).join(", ") || "-"}`);
    }
  }

  console.log("\nPostgres services (postgres.one)");
  const postgresList = collectPostgres(projects);
  if (postgresList.length === 0) console.log("  none visible to this key");
  for (const summary of postgresList.slice(0, 5)) {
    const id = String(summary.postgresId);
    const postgres = await attempt(`postgres.one ${id}`, () =>
      dokploy.get("/postgres.one", { postgresId: id }),
    );
    if (!isRecord(postgres)) continue;
    console.log(`  ${text(postgres.name)} (appName ${text(postgres.appName)})`);
    console.log(`    image ${text(postgres.dockerImage)}, database ${text(postgres.databaseName)}, user ${text(postgres.databaseUser)}`);
    console.log(`    password: ${secret(postgres.databasePassword)}, remote server: ${postgres.serverId ? "yes" : "no"}`);
    console.log(`    command ${text(postgres.command)}, args ${asArray(postgres.args).length}, mounts ${asArray(postgres.mounts).length}`);
  }

  console.log("\nS3 destinations (destination.one)");
  const destinations = asArray(await attempt("destination.all", () => dokploy.get("/destination.all")));
  if (destinations.length === 0) console.log("  none visible to this key");
  for (const summary of destinations.filter(isRecord)) {
    const id = String(summary.destinationId);
    const destination = await attempt(`destination.one ${id}`, () =>
      dokploy.get("/destination.one", { destinationId: id }),
    );
    if (!isRecord(destination)) continue;
    console.log(`  ${text(destination.name)}, provider ${text(destination.provider)}`);
    console.log(
      `    bucket ${secret(destination.bucket)}, endpoint ${secret(destination.endpoint)}, ` +
        `access key ${secret(destination.accessKey)}, secret key ${secret(destination.secretAccessKey)}`,
    );
  }

  console.log("\nRegistries");
  const registries = asArray(await attempt("registry.all", () => dokploy.get("/registry.all")));
  if (registries.length === 0) console.log("  none visible to this key");
  for (const registry of registries.filter(isRecord)) {
    console.log(`  ${text(registry.registryName)}, password ${secret(registry.password)}`);
  }

  console.log("\nDone. Nothing was changed on the Dokploy instance.");
}

await main();
