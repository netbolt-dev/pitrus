// Steps 3 and 5 of the prototype: a throwaway agent, deployed by Dokploy as a
// compose service next to the source databases. It streams their WAL through a
// replication slot and takes their base backups in chains (a full backup, then
// incremental ones from 17 on), all with the PostgreSQL 19 client tools. Each
// chain gets its own age key pair, whose private key is sealed with the master
// public key and forgotten; everything is encrypted before it is copied to the
// S3 destination declared in Dokploy. The agent never holds a private key.
// Without a destination yet, the agent keeps everything on its volume.
// Safe to run again: it updates the agent and redeploys it.

import { DokployClient } from "./dokploy/client.js";
import { type Json, field, records } from "./lib/json.js";
import { SOURCE_VERSIONS, deployCompose, embedScript, readEnvironment, scriptLabel } from "./lib/prototype.js";
import { masterRecipient } from "./lib/keys.js";
import { RCLONE_ENVIRONMENT, readDestination, s3Env } from "./lib/s3.js";
import { envSecret, loadSettings } from "./lib/settings.js";

const AGENT = "walback-prototype-agent";
const SOURCES = SOURCE_VERSIONS;

const { url, apiKey } = loadSettings();
const dokploy = new DokployClient(url.toString(), apiKey);
const replicationPassword = envSecret("WALBACK_REPLICATION_PASSWORD");

function agentCompose(withUpload: boolean): string {
  const receive = (v: number) => `  receive-${v}:
    image: postgres:19
    restart: unless-stopped
    entrypoint: ["sh", "/walback/receive.sh"]
${scriptLabel("receive.sh")}
    configs:
      - source: receive_script
        target: /walback/receive.sh
    environment:
      SOURCE: "${v}"
      HOST: \${SRC${v}_HOST}
      WALBACK_REPLICATION_PASSWORD: \${WALBACK_REPLICATION_PASSWORD}
    volumes: [spool:/spool]
    networks: [dokploy-network]
`;
  return `configs:
  receive_script:
    content: |
${embedScript("receive.sh")}
  backup_script:
    content: |
${embedScript("backup.sh")}
  upload_script:
    content: |
${embedScript("upload.sh")}

services:
${SOURCES.map(receive).join("")}  backup:
    image: postgres:19
    restart: unless-stopped
    entrypoint: ["sh", "/walback/backup.sh"]
${scriptLabel("backup.sh")}
    depends_on: [${SOURCES.map((v) => `receive-${v}`).join(", ")}]
    configs:
      - source: backup_script
        target: /walback/backup.sh
    environment:
      SOURCES: "${SOURCES.join(" ")}"
${SOURCES.map((v) => `      SRC${v}_HOST: \${SRC${v}_HOST}\n`).join("")}      WALBACK_REPLICATION_PASSWORD: \${WALBACK_REPLICATION_PASSWORD}
      MASTER_RECIPIENT: \${MASTER_RECIPIENT}
      INCREMENTAL_EVERY: \${INCREMENTAL_EVERY:-900}
      FULL_EVERY: \${FULL_EVERY:-3600}
    volumes: [spool:/spool]
    networks: [dokploy-network]
${withUpload ? uploadService : ""}
volumes:
  spool: {}

networks:
  dokploy-network:
    external: true
`;
}

const uploadService = `  upload:
    image: rclone/rclone:1
    restart: unless-stopped
    entrypoint: ["sh", "/walback/upload.sh"]
${scriptLabel("upload.sh")}
    configs:
      - source: upload_script
        target: /walback/upload.sh
    environment:
      UPLOAD_EVERY: "60"
${RCLONE_ENVIRONMENT}
    volumes: [spool:/spool]
`;

async function agentEnv(destination: Json | undefined): Promise<string[]> {
  const { details } = await readEnvironment(dokploy);
  const env: string[] = [];
  for (const v of SOURCES) {
    const summary = records(details.postgres).find((p) => p.name === `source-${v}`);
    if (!summary) throw new Error(`source-${v} not found: run step 2 first`);
    const postgres = await dokploy.get("/postgres.one", { postgresId: field(summary, "postgresId") });
    env.push(`SRC${v}_HOST=${field(postgres, "appName")}`);
  }
  env.push(`WALBACK_REPLICATION_PASSWORD=${replicationPassword}`, `MASTER_RECIPIENT=${await masterRecipient()}`);
  // A new chain every hour; FULL_EVERY=<seconds> pnpm step3 changes it, to test a chain change.
  if (process.env.FULL_EVERY) env.push(`FULL_EVERY=${process.env.FULL_EVERY}`);
  // An incremental backup every 15 minutes from 17 on; INCREMENTAL_EVERY=<seconds> to see one sooner.
  if (process.env.INCREMENTAL_EVERY) env.push(`INCREMENTAL_EVERY=${process.env.INCREMENTAL_EVERY}`);
  return destination ? [...env, ...s3Env(destination)] : env;
}

const destination = await readDestination(dokploy);
if (!destination) console.log("No S3 destination in Dokploy yet: the agent runs without the copy to S3.");
const { environmentId } = await readEnvironment(dokploy);
await deployCompose(dokploy, environmentId, AGENT, agentCompose(destination !== undefined), await agentEnv(destination));
console.log(`\n${AGENT} deployed. The first base backups and copies take a minute or two.`);
console.log("Next: pnpm check 20, for the agent's output and the replication commands in each database's log.");
