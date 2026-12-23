import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));

export function loadSettings(): { url: URL; apiKey: string } {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // No .env file: rely on the environment alone.
  }
  const rawUrl = process.env.DOKPLOY_URL ?? "";
  // WALBACK_AS=member runs a step with the dedicated member's key instead of the main one.
  const keyName = process.env.WALBACK_AS === "member" ? "DOKPLOY_MEMBER_API_KEY" : "DOKPLOY_API_KEY";
  const apiKey = process.env[keyName] ?? "";
  if (!rawUrl || !apiKey) {
    console.error(`Set DOKPLOY_URL and ${keyName} in the .env file at the repository root.`);
    process.exit(1);
  }
  const url = new URL(rawUrl);
  if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    console.warn("Warning: plain HTTP, the API key travels unencrypted.\n");
  }
  return { url, apiKey };
}

export const randomSecret = (): string => randomBytes(24).toString("base64url");

// Saves a value in .env, so that later steps find it.
export function saveEnv(name: string, value: string): void {
  appendFileSync(envFile, `${name}=${value}\n`, { mode: 0o600 });
  process.env[name] = value;
}

// Returns the secret stored under `name` in .env, generating and saving it on
// first use so that later steps find the same value.
export function envSecret(name: string): string {
  const existing = process.env[name];
  if (existing) return existing;
  const value = randomSecret();
  saveEnv(name, value);
  return value;
}
