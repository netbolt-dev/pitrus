// Step 4 of the prototype: restore a source database to a chosen minute, as a new
// Dokploy database, without any image of our own.
//   1. The restored database is created with the source's image, user and
//      password, and is not deployed: Dokploy only records its data volume.
//   2. A one-shot compose service fills that volume: fetch.sh downloads and
//      decrypts the backup chain and the WAL, prepare.sh (on the source's own
//      image) builds the data directory and asks for a recovery to the minute.
//      This script, in the interface's place, picks the chain in the bucket and
//      opens its sealed key with the master key: the one-shot service only gets
//      the keys of that chain and the next one, never the master key.
//   3. The restored database is deployed: its own image replays the WAL up to
//      the minute and opens the database.
//   4. verify.sh compares the restored rows with the source's, then the one-shot
//      service is deleted, keeping the volume.
// Usage: pnpm step4 <15|18> [target time in UTC, such as 2026-12-18T13:42:00Z;
// by default three minutes ago, on the minute]

import { DokployClient } from "./dokploy/client.js";
import { type Json, field, isRecord, records } from "./lib/json.js";
import {
  SOURCE_VERSIONS,
  deployCompose,
  embedScript,
  readEnvironment,
  scriptLabel,
  waitForExit,
} from "./lib/prototype.js";
import { unsealChainKey } from "./lib/keys.js";
import { Bucket, RCLONE_ENVIRONMENT, S3_PREFIX, readDestination, s3Env } from "./lib/s3.js";
import { loadSettings } from "./lib/settings.js";

const version = Number(process.argv[2]);
if (!(SOURCE_VERSIONS as readonly number[]).includes(version)) {
  console.error(`Usage: pnpm step4 <${SOURCE_VERSIONS.join("|")}> [target time in UTC, such as 2026-12-18T13:42:00Z]`);
  process.exit(1);
}
const target = process.argv[3] ? new Date(process.argv[3]) : new Date(Math.floor(Date.now() / 60_000) * 60_000 - 180_000);
if (Number.isNaN(target.getTime()) || Date.now() - target.getTime() < 120_000) {
  console.error("The target time must be valid and at least two minutes ago: the agent copies to S3 every minute.");
  process.exit(1);
}
const targetTime = target.toISOString().replace("T", " ").replace(/\.\d+Z$/, "+00");
// Backups started at least a minute before the target have ended before it.
const chainBefore = new Date(target.getTime() - 60_000).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const stamp = target.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

const { url, apiKey } = loadSettings();
const dokploy = new DokployClient(url.toString(), apiKey);
const RESTORE = `walback-prototype-restore-${version}`;

// The settings that make the source run, copied to the restored database
// (section 4.3 of the specification). Never what would collide with the source:
// its external port, published ports (endpointSpecSwarm), Swarm labels (they can
// carry a Traefik route), or volumes and host folders (two databases would share
// files). Dokploy v0.31.12 has no route that sets shmSize or logDriverSwarm.
const COPIED_SETTINGS = [
  "command",
  "args",
  "env",
  "memoryReservation",
  "memoryLimit",
  "cpuReservation",
  "cpuLimit",
  "healthCheckSwarm",
  "restartPolicySwarm",
  "placementSwarm",
  "updateConfigSwarm",
  "rollbackConfigSwarm",
  "modeSwarm",
  "networkSwarm",
  "stopGracePeriodSwarm",
  "ulimitsSwarm",
  "networkIds",
  "detachDokployNetwork",
] as const;

async function copySettings(source: Json, postgresId: string): Promise<void> {
  const settings = Object.fromEntries(
    COPIED_SETTINGS.filter((key) => source[key] !== null && source[key] !== undefined).map((key) => [key, source[key]]),
  );
  await dokploy.post("/postgres.update", { postgresId, ...settings } as { postgresId: string });
  const files = records(source.mounts).filter((m) => m.type === "file");
  for (const mount of files) {
    await dokploy.post("/mounts.create", {
      type: "file",
      filePath: field(mount, "filePath"),
      content: field(mount, "content"),
      mountPath: field(mount, "mountPath"),
      serviceId: postgresId,
      serviceType: "postgres",
    });
  }
  const skipped = ["externalPort", "endpointSpecSwarm", "labelsSwarm", "shmSize", "logDriverSwarm"].filter(
    (key) => source[key] !== null && source[key] !== undefined,
  );
  const others = records(source.mounts).filter((m) => m.type !== "file").length - 1;
  console.log(
    `copied from the source: ${Object.keys(settings).join(", ") || "no setting"}, ${files.length} file mounts` +
      (skipped.length ? `; not copied: ${skipped.join(", ")}` : "") +
      (others > 0 ? `; ${others} other volume or folder mounts not copied` : ""),
  );
}

async function postgresByName(name: string): Promise<Json> {
  const { details } = await readEnvironment(dokploy);
  const summary = records(details.postgres).find((p) => p.name === name);
  if (!summary) throw new Error(`${name} not found`);
  const postgres = await dokploy.get("/postgres.one", { postgresId: field(summary, "postgresId") });
  if (!isRecord(postgres)) throw new Error("postgres.one returned nothing");
  return postgres;
}

function report(title: string, lines: string[]): void {
  console.log(`\n${title}:`);
  for (const line of lines) console.log(`  ${line.replace(/^\S+Z /, "").trim()}`);
}

function prepareCompose(image: string): string {
  return `configs:
  fetch_script:
    content: |
${embedScript("fetch.sh")}
  prepare_script:
    content: |
${embedScript("prepare.sh")}

services:
  fetch:
    image: rclone/rclone:1
    restart: "no"
    entrypoint: ["sh", "/walback/fetch.sh"]
${scriptLabel("fetch.sh")}
    configs:
      - source: fetch_script
        target: /walback/fetch.sh
    environment:
      SOURCE: "${version}"
      CHAIN_BEFORE: \${CHAIN_BEFORE}
      CHAIN: \${CHAIN}
      CHAINS: \${CHAINS}
      CHAIN_IDENTITIES: \${CHAIN_IDENTITIES}
${RCLONE_ENVIRONMENT}
    volumes: [target:/volume]
  prepare:
    image: ${image}
    restart: "no"
    entrypoint: ["sh", "/walback/prepare.sh"]
${scriptLabel("prepare.sh")}
    depends_on:
      fetch:
        condition: service_completed_successfully
    configs:
      - source: prepare_script
        target: /walback/prepare.sh
    environment:
      TARGET_TIME: \${TARGET_TIME}
    volumes: [target:/volume]

volumes:
  target:
    name: \${TARGET_VOLUME}
`;
}

function verifyCompose(image: string): string {
  return `configs:
  verify_script:
    content: |
${embedScript("verify.sh")}

services:
  verify:
    image: ${image}
    restart: "no"
    entrypoint: ["sh", "/walback/verify.sh"]
${scriptLabel("verify.sh")}
    configs:
      - source: verify_script
        target: /walback/verify.sh
    environment:
      RESTORED_HOST: \${RESTORED_HOST}
      SOURCE_HOST: \${SOURCE_HOST}
      DB_USER: \${DB_USER}
      DB_PASSWORD: \${DB_PASSWORD}
      DB_NAME: \${DB_NAME}
      TARGET_TIME: \${TARGET_TIME}
    networks: [dokploy-network]

networks:
  dokploy-network:
    external: true
`;
}

async function runJob(environmentId: string, composeFile: string, env: string[], service: string): Promise<string> {
  let composeId: string;
  try {
    composeId = await deployCompose(dokploy, environmentId, RESTORE, composeFile, env);
  } catch (error) {
    // A failed dependency (fetch) fails the deployment itself: show its output.
    const compose = records((await readEnvironment(dokploy)).details.compose).find((c) => c.name === RESTORE);
    if (compose && service === "prepare") {
      const fetch = await waitForExit(dokploy, field(compose, "composeId"), "fetch", 10_000).catch(() => undefined);
      if (fetch) report(`fetch (exit code ${fetch.exitCode})`, fetch.lines);
    }
    throw error;
  }
  const { exitCode, lines } = await waitForExit(dokploy, composeId, service);
  report(`${service} (exit code ${exitCode})`, lines);
  if (exitCode !== 0) throw new Error(`${service} failed: the restored database is left undeployed`);
  return composeId;
}

console.log(`Restoring source-${version} to ${targetTime}`);
const destination = await readDestination(dokploy);
if (!destination) throw new Error("No S3 destination in Dokploy: run step 3 with one first");
const source = await postgresByName(`source-${version}`);
const { environmentId } = await readEnvironment(dokploy);
const image = field(source, "dockerImage");

// 0. In the interface's place: check that the bucket holds only ciphertext, pick
// the chain, and open the keys the restore needs.
const bucket = new Bucket(destination);
const root = `${S3_PREFIX}/${version}/`;
const objects = await bucket.keys(root);
const plain = objects.filter((key) => !key.endsWith(".age"));
const sample = objects.find((key) => key.endsWith(".tar.gz.age"));
const header = sample ? new TextDecoder().decode(await bucket.bytes(sample, "bytes=0-20")) : "";
console.log(
  `bucket: ${objects.length} objects under ${root}, ${plain.length} not encrypted; ` +
    `a backup starts with "${header}"`,
);
const chains = [...new Set(objects.map((key) => /chains\/([^/]+)\//.exec(key.slice(root.length))?.[1]))]
  .filter((chain): chain is string => chain !== undefined)
  .sort();
const hasFullBefore = (chain: string) =>
  objects.some((key) => {
    const backup = new RegExp(`chains/${chain}/base/(\\d{8}T\\d{6}Z)-full\\.tar\\.gz\\.age$`).exec(key);
    return backup?.[1] !== undefined && backup[1] < chainBefore;
  });
const chain = chains.filter(hasFullBefore).at(-1);
if (!chain) throw new Error(`no chain with a full backup started before ${chainBefore}`);
const next = chains[chains.indexOf(chain) + 1];
const opened = [chain, ...(next ? [next] : [])];
const identities: string[] = [];
for (const c of opened) identities.push(await unsealChainKey(await bucket.bytes(`${root}chains/${c}/key.age`)));
console.log(`chain ${chain}${next ? `, and ${next} for the WAL written after it` : ""}: keys opened with the master key`);

// 1. The restored database, created like the source and not deployed.
const name = `restored-${version}-${stamp}`;
console.log(`creating ${name} with ${image}, the source's user, password and settings`);
const created = await dokploy.post("/postgres.create", {
  name,
  appName: name,
  databaseName: field(source, "databaseName"),
  databaseUser: field(source, "databaseUser"),
  databasePassword: field(source, "databasePassword"),
  dockerImage: image,
  environmentId,
  ...(typeof source.serverId === "string" ? { serverId: source.serverId } : {}),
  description: `Restore of source-${version} to ${targetTime} (Walback prototype)`,
});
await copySettings(source, field(created, "postgresId"));
const restored = await dokploy.get("/postgres.one", { postgresId: field(created, "postgresId") });
const dataMount = records(isRecord(restored) ? restored.mounts : []).find((m) => m.type === "volume");
if (!dataMount) throw new Error(`${name} has no data volume`);
const volume = field(dataMount, "volumeName");
console.log(`data volume ${volume}, mounted at ${String(dataMount.mountPath)}`);

// 2. The one-shot service fills the volume.
await runJob(
  environmentId,
  prepareCompose(image),
  [
    `CHAIN_BEFORE=${chainBefore}`,
    `CHAIN=${chain}`,
    `CHAINS=${opened.join(" ")}`,
    `CHAIN_IDENTITIES=${identities.join(" ")}`,
    `TARGET_TIME=${targetTime}`,
    `TARGET_VOLUME=${volume}`,
    ...s3Env(destination),
  ],
  "prepare",
);

// 3. The restored database starts on the prepared volume and replays the WAL.
console.log(`\n${name}: deploying`);
await dokploy.post("/postgres.deploy", { postgresId: field(created, "postgresId") }, { timeoutMs: 600_000 });

// 4. Check, then remove the one-shot service, keeping the volume.
const composeId = await runJob(
  environmentId,
  verifyCompose(image),
  [
    `RESTORED_HOST=${field(restored, "appName")}`,
    `SOURCE_HOST=${field(source, "appName")}`,
    `DB_USER=${field(source, "databaseUser")}`,
    `DB_PASSWORD=${field(source, "databasePassword")}`,
    `DB_NAME=${field(source, "databaseName")}`,
    `TARGET_TIME=${targetTime}`,
  ],
  "verify",
);
const logs = await dokploy.get("/postgres.readLogs", { postgresId: field(created, "postgresId"), tail: 200 });
const recovery = String(logs)
  .split("\n")
  .filter((line) => /recovery|redo|timeline|consistent|ready to accept|FATAL|ERROR|PANIC/.test(line));
report(`${name} log`, recovery);
await dokploy.post("/compose.delete", { composeId, deleteVolumes: false });
const left = records((await readEnvironment(dokploy)).details.compose).filter((c) => c.name === RESTORE);
console.log(`\none-shot service and its variables (chain keys included) left in Dokploy: ${left.length}`);
const after = await dokploy.get("/postgres.one", { postgresId: field(created, "postgresId") });
console.log(`\n${RESTORE} deleted. ${name} in Dokploy: status ${String(isRecord(after) ? after.applicationStatus : "?")}.`);
