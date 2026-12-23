// Generates src/generated/routes.ts, the types of the inputs of every route of Dokploy's API, from the openapi.json
// that Dokploy publishes at the root of its repository for a release (docs/adr/0014-dokploy-adapter.md).
//
//   pnpm --filter @pitrus/platform-dokploy generate:client [release tag] [path to a local openapi.json]
//
// Without a path, the file is read from the release's tag on GitHub. Dokploy's openapi.json describes the inputs of
// each route but none of its responses (architecture, section 5.5): responses are typed by hand in the adapter.
// Run with Node.js alone (type stripping), so that the generation needs no dependency.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Schema = Readonly<Record<string, unknown>>;

const release = process.argv[2] ?? "v0.31.13";
const localPath = process.argv[3];
const source = `https://raw.githubusercontent.com/Dokploy/dokploy/${release}/openapi.json`;
const output = fileURLToPath(new URL("../src/generated/routes.ts", import.meta.url));

async function readSpecification(): Promise<string> {
  if (localPath !== undefined) {
    return readFileSync(localPath, "utf8");
  }
  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(`Could not read ${source}: HTTP ${String(response.status)}.`);
  }
  return response.text();
}

function isSchema(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemas(value: unknown): Schema[] {
  return Array.isArray(value) ? value.filter(isSchema) : [];
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

function key(name: string): string {
  return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

/** The TypeScript type of a JSON schema, in the subset Dokploy's openapi.json uses. */
function typeOf(schema: Schema): string {
  if (typeof schema.$ref === "string") {
    return "unknown";
  }
  const variants = schemas(schema.anyOf ?? schema.oneOf);
  if (variants.length > 0) {
    return [...new Set(variants.map(typeOf))].join(" | ");
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  }
  switch (schema.type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return isSchema(schema.items) ? `(${typeOf(schema.items)})[]` : "unknown[]";
    case "object":
      return objectType(schema);
    default:
      return "unknown";
  }
}

function objectType(schema: Schema): string {
  const properties = isSchema(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const fields = Object.entries(properties)
    .filter((entry): entry is [string, Schema] => isSchema(entry[1]))
    .map(([name, property]) => `${key(name)}${required.has(name) ? "" : "?"}: ${typeOf(property)};`);
  if (fields.length === 0) {
    return isSchema(schema.additionalProperties)
      ? `Record<string, ${typeOf(schema.additionalProperties)}>`
      : "Record<string, unknown>";
  }
  return `{ ${fields.join(" ")} }`;
}

/** The input of a GET route: its query parameters. */
function queryType(operation: Schema): string {
  const parameters = schemas(operation.parameters).filter((parameter) => parameter.in === "query");
  if (parameters.length === 0) {
    return "Record<string, never>";
  }
  const fields = parameters.map((parameter) => {
    const schema = isSchema(parameter.schema) ? parameter.schema : {};
    return `${key(String(parameter.name))}${parameter.required === true ? "" : "?"}: ${typeOf(schema)};`;
  });
  return `{ ${fields.join(" ")} }`;
}

/** The input of a POST route: its JSON body. */
function bodyType(operation: Schema): string {
  const body = isSchema(operation.requestBody) ? operation.requestBody : {};
  const content = isSchema(body.content) ? body.content : {};
  const json = content["application/json"];
  const schema = isSchema(json) && isSchema(json.schema) ? json.schema : undefined;
  return schema === undefined ? "Record<string, never>" : typeOf(schema);
}

const text = await readSpecification();
const digest = createHash("sha256").update(text).digest("hex");
const specification: unknown = JSON.parse(text);
if (!isSchema(specification) || !isSchema(specification.paths)) {
  throw new Error("The file is not an OpenAPI document with paths.");
}

const lines: string[] = [];
for (const [path, operations] of Object.entries(specification.paths).sort(([a], [b]) => a.localeCompare(b))) {
  if (!isSchema(operations)) continue;
  const route = path.replace(/^\//u, "");
  if (isSchema(operations.get)) {
    lines.push(`  ${JSON.stringify(route)}: { method: "GET"; input: ${queryType(operations.get)} };`);
  } else if (isSchema(operations.post)) {
    lines.push(`  ${JSON.stringify(route)}: { method: "POST"; input: ${bodyType(operations.post)} };`);
  }
}

const header = [
  "// Generated by scripts/generate-client.ts: do not edit. Regenerate for another release of Dokploy with",
  "// `pnpm --filter @pitrus/platform-dokploy generate:client <release tag>`.",
  `// Source: openapi.json of Dokploy ${release} (${source}),`,
  `// SHA-256 ${digest}.`,
  "",
  `/** The release of Dokploy these routes were generated from. */`,
  `export const GENERATED_FROM = ${JSON.stringify(release)};`,
  "",
  "/** Every route of Dokploy's API, by name, with its method and the type of its input. */",
  "export interface DokployRoutes {",
];
writeFileSync(output, `${[...header, ...lines, "}"].join("\n")}\n`);
execFileSync("pnpm", ["-w", "exec", "prettier", "--write", output], { stdio: "inherit" });
console.log(`${String(lines.length)} routes written to src/generated/routes.ts from Dokploy ${release}.`);
