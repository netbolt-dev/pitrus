// What the tools read of Dokploy's answers, which its openapi.json does not describe, and where they find things in
// the test project.

import { type LiveClient, TEST_PROJECT } from "./access.js";

export type Json = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The records of a list, or none if it is not a list. */
export function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** A record, or an error naming what was expected. */
export function record(value: unknown, what: string): Json {
  if (!isRecord(value)) throw new Error(`Dokploy returned no ${what}.`);
  return value;
}

/** A string field that must be there. */
export function text(value: Json, name: string): string {
  const field = value[name];
  if (typeof field !== "string") throw new Error(`Dokploy returned no text field "${name}".`);
  return field;
}

/** The kinds of service a Dokploy environment lists, by the key of each list. */
export const SERVICE_KINDS = ["applications", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"];

/** The environment of the test project, as the given key sees it. */
export async function testEnvironment(client: LiveClient): Promise<string> {
  const project = records(await client.get("project.all", {})).find((item) => item.name === TEST_PROJECT);
  const environment = project === undefined ? undefined : records(project.environments)[0];
  if (environment === undefined) {
    throw new Error(`The key does not see the project ${TEST_PROJECT}: prepare it first.`);
  }
  return text(environment, "environmentId");
}

/** The services of one kind in an environment. */
export async function servicesOf(client: LiveClient, environmentId: string, kind: string): Promise<Json[]> {
  return records(record(await client.get("environment.one", { environmentId }), "environment")[kind]);
}

/** The names of every service of every project the key sees, one line per environment, sorted. */
export async function inventory(client: LiveClient): Promise<string[]> {
  const lines: string[] = [];
  for (const project of records(await client.get("project.all", {}))) {
    for (const environment of records(project.environments)) {
      const names = SERVICE_KINDS.flatMap((kind) => records(environment[kind]).map((item) => text(item, "name")));
      lines.push(`${text(project, "name")}/${text(environment, "name")}: ${names.sort().join(", ")}`);
    }
  }
  return lines.sort();
}

/** The lines of an inventory that are not in the other: `- ` those gone, then `+ ` those new. */
export function changes(before: readonly string[], after: readonly string[]): string[] {
  const kept = new Set(before);
  const now = new Set(after);
  return [
    ...before.filter((line) => !now.has(line)).map((line) => `- ${line}`),
    ...after.filter((line) => !kept.has(line)).map((line) => `+ ${line}`),
  ];
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Calls `probe` every `everyMs` until it gives a value, for at most `timeoutMs`; fails with `what` otherwise. */
export async function waitFor<T>(
  what: string,
  probe: () => Promise<T | undefined>,
  options: { readonly timeoutMs: number; readonly everyMs?: number },
): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(options.everyMs ?? 3_000);
  }
}
