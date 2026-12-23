// The S3 destination, read from Dokploy's API or from Walback's own settings,
// and handed to rclone the way Dokploy hands it for its own backups.

import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import type { DokployClient } from "../dokploy/client.js";
import { type Json, field, isRecord, records } from "./json.js";

// Step 5 on: everything under this prefix is encrypted. Steps 3 and 4 used
// walback-prototype/, unencrypted.
export const S3_PREFIX = "walback-prototype-sealed";

// The fields Walback keeps of a destination, in .env as WALBACK_S3_<NAME>.
export const OWN_S3_SETTINGS = {
  BUCKET: "bucket",
  ENDPOINT: "endpoint",
  REGION: "region",
  PROVIDER: "provider",
  ACCESS_KEY: "accessKey",
  SECRET_KEY: "secretAccessKey",
  FLAGS: "additionalFlags",
} as const;

// Walback's own copy of the S3 settings, as the user would type them in its
// interface: a member's key cannot read Dokploy's destinations (section 5.5).
function ownDestination(): Json | undefined {
  if (!process.env.WALBACK_S3_ACCESS_KEY) return undefined;
  const destination: Json = { name: "Walback's own settings" };
  for (const [name, key] of Object.entries(OWN_S3_SETTINGS)) {
    const value = process.env[`WALBACK_S3_${name}`] ?? "";
    destination[key] = key === "additionalFlags" ? value.split(" ").filter(Boolean) : value;
  }
  console.log("destination: Walback's own S3 settings, from .env");
  return destination;
}

// The destination to use, or undefined when none is declared: Walback's own
// settings when .env holds them, otherwise the destination declared in Dokploy.
// With several in Dokploy, WALBACK_S3_DESTINATION in .env names the one to use.
export async function readDestination(dokploy: DokployClient, fromDokploy = false): Promise<Json | undefined> {
  const own = fromDokploy ? undefined : ownDestination();
  if (own) return own;
  const wanted = process.env.WALBACK_S3_DESTINATION;
  const all = records(await dokploy.get("/destination.all"));
  const candidates = wanted ? all.filter((d) => d.name === wanted) : all;
  const [chosen] = candidates;
  if (!chosen) return undefined;
  if (candidates.length > 1) {
    console.error("Several S3 destinations: name the one to use in WALBACK_S3_DESTINATION in the .env file.");
    process.exit(1);
  }
  const destination = await dokploy.get("/destination.one", { destinationId: field(chosen, "destinationId") });
  if (!isRecord(destination)) throw new Error("destination.one returned nothing");
  const returned = (key: string) =>
    typeof destination[key] === "string" && destination[key] !== "" ? "returned" : "not returned";
  console.log(
    `destination ${String(destination.name)}: provider ${String(destination.provider ?? "none")}, ` +
      `access key ${returned("accessKey")}, secret key ${returned("secretAccessKey")}`,
  );
  if (returned("accessKey") !== "returned" || returned("secretAccessKey") !== "returned") {
    throw new Error("destination.one does not return the keys: this destination cannot be used");
  }
  return destination;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

// The compose service's variables for a destination, read by RCLONE_ENVIRONMENT.
export function s3Env(destination: Json): string[] {
  const flags = Array.isArray(destination.additionalFlags) ? destination.additionalFlags.join(" ") : "";
  return [
    `S3_BUCKET=${field(destination, "bucket")}`,
    `S3_PREFIX=${S3_PREFIX}`,
    `S3_EXTRA_FLAGS=${flags}`,
    `S3_PROVIDER=${text(destination.provider)}`,
    `S3_ACCESS_KEY=${field(destination, "accessKey")}`,
    `S3_SECRET_KEY=${field(destination, "secretAccessKey")}`,
    `S3_REGION=${text(destination.region)}`,
    `S3_ENDPOINT=${field(destination, "endpoint")}`,
  ];
}

// The `environment:` entries of an rclone container (`:s3:` remote), with the
// flags Dokploy itself passes to rclone (getS3Credentials in Dokploy's code).
export const RCLONE_ENVIRONMENT = `      S3_BUCKET: \${S3_BUCKET}
      S3_PREFIX: \${S3_PREFIX}
      S3_EXTRA_FLAGS: \${S3_EXTRA_FLAGS:-}
      RCLONE_S3_PROVIDER: \${S3_PROVIDER:-Other}
      RCLONE_S3_ACCESS_KEY_ID: \${S3_ACCESS_KEY}
      RCLONE_S3_SECRET_ACCESS_KEY: \${S3_SECRET_KEY}
      RCLONE_S3_REGION: \${S3_REGION:-}
      RCLONE_S3_ENDPOINT: \${S3_ENDPOINT}
      RCLONE_S3_NO_CHECK_BUCKET: "true"
      RCLONE_S3_FORCE_PATH_STYLE: "true"`;

// The interface reads the bucket itself (chain, sealed keys), as Walback's will.
export class Bucket {
  readonly #client: S3Client;
  readonly #bucket: string;

  constructor(destination: Json) {
    this.#bucket = field(destination, "bucket");
    this.#client = new S3Client({
      endpoint: field(destination, "endpoint"),
      region: text(destination.region) || "us-east-1",
      forcePathStyle: true,
      credentials: {
        accessKeyId: field(destination, "accessKey"),
        secretAccessKey: field(destination, "secretAccessKey"),
      },
    });
  }

  async keys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.#client.send(
        new ListObjectsV2Command({ Bucket: this.#bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const object of page.Contents ?? []) if (object.Key) keys.push(object.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async bytes(key: string, range?: string): Promise<Uint8Array> {
    const object = await this.#client.send(new GetObjectCommand({ Bucket: this.#bucket, Key: key, Range: range }));
    if (!object.Body) throw new Error(`${key}: empty answer`);
    return object.Body.transformToByteArray();
  }
}
