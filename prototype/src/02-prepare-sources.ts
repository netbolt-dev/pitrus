// Step 2 of the prototype: a source database per version, created and then activated the
// way Walback would activate an existing database, through the Dokploy API only.
// A one-shot job creates the replication role and checks a replication
// connection; a writer adds one timestamped row per second to each database.
// Safe to run again: it reuses what already exists.

import { DokployClient } from "./dokploy/client.js";
import { type Json, field, isRecord, records } from "./lib/json.js";
import {
  SOURCE_VERSIONS,
  deployCompose,
  embedScript,
  findOrCreateEnvironment,
  scriptLabel,
} from "./lib/prototype.js";
import { envSecret, loadSettings, randomSecret } from "./lib/settings.js";

const TOOLS = "walback-prototype-tools";
const HBA_PATH = "/etc/postgresql/pg_hba.conf";

// The official image's rules, plus replication for the walback role from the
// networks the container is attached to (dokploy-network among them).
const HBA = `local   all          all                    trust
host    all          all          127.0.0.1/32  trust
host    all          all          ::1/128       trust
local   replication  all                    trust
host    replication  walback      samenet       scram-sha-256
host    all          all          all           scram-sha-256
`;

const SOURCES = SOURCE_VERSIONS.map((version) => ({
  version,
  name: `source-${version}`,
  image: `postgres:${version}`,
}));

const activationArgs = (version: number): string[] => [
  "-c", `hba_file=${HBA_PATH}`,
  "-c", "max_slot_wal_keep_size=1GB",
  "-c", "log_replication_commands=on",
  ...(version >= 17 ? ["-c", "summarize_wal=on"] : []),
];

const { url, apiKey } = loadSettings();
const dokploy = new DokployClient(url.toString(), apiKey);
const replicationPassword = envSecret("WALBACK_REPLICATION_PASSWORD");

async function postgresIn(environmentId: string): Promise<Json[]> {
  const environment = await dokploy.get("/environment.one", { environmentId });
  return isRecord(environment) ? records(environment.postgres) : [];
}

async function deployPostgres(postgresId: string, name: string): Promise<Json> {
  console.log(`${name}: deploying`);
  await dokploy.post("/postgres.deploy", { postgresId }, { timeoutMs: 600_000 });
  const postgres = await dokploy.get("/postgres.one", { postgresId });
  if (!isRecord(postgres) || postgres.applicationStatus !== "done") {
    throw new Error(`${name}: deployment ended with status ${isRecord(postgres) ? postgres.applicationStatus : "?"}`);
  }
  return postgres;
}

async function prepareSource(environmentId: string, source: (typeof SOURCES)[number]): Promise<Json> {
  let summary = (await postgresIn(environmentId)).find((p) => p.name === source.name);
  if (!summary) {
    console.log(`${source.name}: creating with ${source.image}`);
    summary = (await dokploy.post("/postgres.create", {
      name: source.name,
      appName: source.name,
      databaseName: "app",
      databaseUser: "app",
      databasePassword: randomSecret(),
      dockerImage: source.image,
      environmentId,
    })) as Json;
    await deployPostgres(field(summary, "postgresId"), source.name);
  }
  const postgresId = field(summary, "postgresId");
  let postgres = (await dokploy.get("/postgres.one", { postgresId })) as Json;

  // Activation, as on a database that already runs: rule file, arguments, restart.
  let changed = false;
  if (!records(postgres.mounts).some((m) => m.mountPath === HBA_PATH)) {
    console.log(`${source.name}: mounting ${HBA_PATH}`);
    await dokploy.post("/mounts.create", {
      type: "file",
      filePath: "pg_hba.conf",
      content: HBA,
      mountPath: HBA_PATH,
      serviceId: postgresId,
      serviceType: "postgres",
    });
    changed = true;
  }
  const args = activationArgs(source.version);
  if (JSON.stringify(postgres.args ?? []) !== JSON.stringify(args)) {
    console.log(`${source.name}: setting arguments ${args.filter((a) => a !== "-c").join(" ")}`);
    await dokploy.post("/postgres.update", { postgresId, args });
    changed = true;
  }
  if (changed) postgres = await deployPostgres(postgresId, source.name);
  console.log(`${source.name}: active (appName ${String(postgres.appName)})`);
  return postgres;
}

function toolsCompose(): string {
  const environment = [
    `SOURCES: "${SOURCE_VERSIONS.join(" ")}"`,
    ...SOURCES.flatMap(({ version: v }) => [
      `SRC${v}_HOST: \${SRC${v}_HOST}`,
      `SRC${v}_USER: \${SRC${v}_USER}`,
      `SRC${v}_PASSWORD: \${SRC${v}_PASSWORD}`,
      `SRC${v}_DB: \${SRC${v}_DB}`,
    ]),
  ];
  const block = (extra: string[] = []) =>
    [...environment, ...extra].map((line) => `      ${line}`).join("\n");
  return `configs:
  setup_script:
    content: |
${embedScript("setup.sh")}
  writer_script:
    content: |
${embedScript("writer.sh")}

services:
  setup:
    image: postgres:19
    restart: "no"
    entrypoint: ["sh", "/walback/setup.sh"]
${scriptLabel("setup.sh")}
    configs:
      - source: setup_script
        target: /walback/setup.sh
    environment:
${block(["WALBACK_REPLICATION_PASSWORD: ${WALBACK_REPLICATION_PASSWORD}"])}
    networks: [dokploy-network]
  writer:
    image: postgres:19
    restart: unless-stopped
    entrypoint: ["sh", "/walback/writer.sh"]
${scriptLabel("writer.sh")}
    depends_on:
      setup:
        condition: service_completed_successfully
    configs:
      - source: writer_script
        target: /walback/writer.sh
    environment:
${block()}
    networks: [dokploy-network]

networks:
  dokploy-network:
    external: true
`;
}

function toolsEnv(sources: Json[]): string[] {
  const env = SOURCES.flatMap(({ version: v }, index) => {
    const source = sources[index] as Json;
    return [
      `SRC${v}_HOST=${field(source, "appName")}`,
      `SRC${v}_USER=${field(source, "databaseUser")}`,
      `SRC${v}_PASSWORD=${field(source, "databasePassword")}`,
      `SRC${v}_DB=${field(source, "databaseName")}`,
    ];
  });
  env.push(`WALBACK_REPLICATION_PASSWORD=${replicationPassword}`);
  return env;
}

const environmentId = await findOrCreateEnvironment(dokploy);
const sources: Json[] = [];
for (const source of SOURCES) sources.push(await prepareSource(environmentId, source));
await deployCompose(dokploy, environmentId, TOOLS, toolsCompose(), toolsEnv(sources));
console.log(`\n${TOOLS} deployed.`);
console.log("Next: pnpm check, for the setup job's output and the IDENTIFY_SYSTEM lines in each database's log.");
