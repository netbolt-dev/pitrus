// What every step shares: the test project, and compose services deployed by
// Dokploy from a file written here.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DokployClient } from "../dokploy/client.js";
import { type Json, field, isRecord, records, sleep } from "./json.js";

export const PROJECT = "walback-prototype";

// The PostgreSQL versions Walback supports (section 2 of the specification), one
// source database each, named source-<version>, on the official postgres:<version> image.
export const SOURCE_VERSIONS = [15, 16, 17, 18, 19] as const;

async function findEnvironmentId(dokploy: DokployClient): Promise<string | undefined> {
  const project = records(await dokploy.get("/project.all")).find((p) => p.name === PROJECT);
  const environment = records(project?.environments)[0];
  return environment ? field(environment, "environmentId") : undefined;
}

export async function findOrCreateEnvironment(dokploy: DokployClient): Promise<string> {
  const existing = await findEnvironmentId(dokploy);
  if (existing) return existing;
  console.log(`creating project ${PROJECT}`);
  const created = await dokploy.post("/project.create", {
    name: PROJECT,
    description: "Walback prototype, safe to delete",
  });
  if (!isRecord(created)) throw new Error("project.create returned nothing");
  return field(created.environment, "environmentId");
}

// The environment with its services (postgres, compose...), or an error if step 2 has not run.
export async function readEnvironment(dokploy: DokployClient): Promise<{ environmentId: string; details: Json }> {
  const environmentId = await findEnvironmentId(dokploy);
  if (!environmentId) throw new Error(`Project ${PROJECT} not found: run step 2 first`);
  const details = await dokploy.get("/environment.one", { environmentId });
  if (!isRecord(details)) throw new Error("environment.one returned nothing");
  return { environmentId, details };
}

const readScript = (script: string): string =>
  readFileSync(new URL(`../../compose/${script}`, import.meta.url), "utf8");

// A script from compose/, indented to sit under `content: |` in a compose file.
// Compose interpolates "$": every "$" is doubled.
export function embedScript(script: string): string {
  return readScript(script).replaceAll("$", "$$$$").replace(/^/gm, "      ").trimEnd();
}

// A label carrying the script's hash. Dokploy deploys with `docker compose up -d`,
// which does not recreate a container when only a config's content changes: the
// label changes with the script, and the container is recreated.
export function scriptLabel(script: string): string {
  const hash = createHash("sha256").update(readScript(script)).digest("hex").slice(0, 12);
  return `    labels: ["walback.script=${hash}"]`;
}

const logLines = (logs: unknown): string[] =>
  (typeof logs === "string" ? logs : JSON.stringify(logs ?? "")).split("\n").filter(Boolean);

// Waits until the one-shot container of `service` in a compose service has
// exited, and returns its exit code and output.
export async function waitForExit(
  dokploy: DokployClient,
  composeId: string,
  service: string,
  timeoutMs = 600_000,
): Promise<{ exitCode: number; lines: string[] }> {
  const compose = await dokploy.get("/compose.one", { composeId });
  const appName = field(compose, "appName");
  for (let waited = 0; waited < timeoutMs; waited += 5_000) {
    const containers = records(
      await dokploy.get("/docker.getContainersByAppNameMatch", { appName, appType: "docker-compose" }),
    );
    const container = containers.find((c) => String(c.name).endsWith(`-${service}-1`));
    if (container?.state === "exited") {
      const lines = logLines(
        await dokploy.get("/compose.readLogs", { composeId, containerId: field(container, "containerId"), tail: 200 }),
      );
      const exitCode = Number(/Exited \((\d+)\)/.exec(String(container.status))?.[1] ?? -1);
      return { exitCode, lines };
    }
    await sleep(5_000);
  }
  throw new Error(`${service}: still running after ${timeoutMs / 60_000} minutes`);
}

// Creates or updates a compose service from a raw file and its variables, deploys
// it and waits for the deployment, which Dokploy runs from a queue.
export async function deployCompose(
  dokploy: DokployClient,
  environmentId: string,
  name: string,
  composeFile: string,
  env: string[],
): Promise<string> {
  const environment = await dokploy.get("/environment.one", { environmentId });
  let compose = isRecord(environment) ? records(environment.compose).find((c) => c.name === name) : undefined;
  if (!compose) {
    console.log(`creating compose ${name}`);
    compose = (await dokploy.post("/compose.create", {
      name,
      appName: name,
      environmentId,
      composeType: "docker-compose",
    })) as Json;
  }
  const composeId = field(compose, "composeId");
  await dokploy.post("/compose.update", {
    composeId,
    sourceType: "raw",
    composeType: "docker-compose",
    composeFile,
    env: env.join("\n"),
  });

  // Dokploy keeps a limited number of deployments per service: the new one is
  // the one whose id was not there before, not the one that makes the list longer.
  const before = new Set(
    records(await dokploy.get("/deployment.allByCompose", { composeId })).map((d) => field(d, "deploymentId")),
  );
  console.log(`${name}: deploying`);
  await dokploy.post("/compose.deploy", { composeId });
  for (let waited = 0; waited < 600_000; waited += 5_000) {
    await sleep(5_000);
    const deployments = records(await dokploy.get("/deployment.allByCompose", { composeId }));
    const latest = deployments
      .filter((d) => !before.has(field(d, "deploymentId")))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if (latest?.status === "done") return composeId;
    if (latest?.status === "error") throw new Error(`${name}: deployment failed`);
  }
  throw new Error(`${name}: deployment still running after 10 minutes`);
}
