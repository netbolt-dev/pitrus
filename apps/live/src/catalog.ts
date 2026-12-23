// The catalog template of Dokploy (catalog/dokploy/blueprints/pitrus, docs/adr/0038), as the trial installs it: its
// files read as they are, the image reference of its service the only thing changed, since the published image does
// not exist before S25. Dokploy's own way to try a template before it is in the catalog is the "Import" of a compose
// service: a base64 of `{ compose, config }`, the docker-compose.yml and the template.toml (`compose.import`, v0.31.13,
// apps/dokploy/server/api/routers/compose.ts), which processes the template exactly as `compose.deployTemplate` does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseToml } from "toml";
import { parse as parseYaml } from "yaml";

/** The folder of the template, as `blueprints/<id>/` of the repository Dokploy/templates. */
export const BLUEPRINT = fileURLToPath(new URL("../../../catalog/dokploy/blueprints/pitrus", import.meta.url));

/** The id of the template, its folder's name and its service's. */
export const TEMPLATE_ID = "pitrus";

/** meta.json of a template, as Dokploy/templates describes it. */
export interface TemplateMeta {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly logo: string;
  readonly links: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
}

/** The template's files, as they are. */
export interface Blueprint {
  readonly folder: string;
  readonly compose: string;
  readonly config: string;
  readonly meta: TemplateMeta;
}

/** template.toml, as Dokploy reads it (`CompleteTemplate`, packages/server/src/templates/processors.ts). */
export interface TemplateConfig {
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly config?: {
    readonly domains?: readonly Readonly<Record<string, unknown>>[];
    readonly env?: unknown;
    readonly mounts?: readonly Readonly<Record<string, unknown>>[];
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

/** A compose file, as far as the rules of the catalog look at it. */
export interface ComposeFile {
  readonly services?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly volumes?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export function readBlueprint(folder = BLUEPRINT): Blueprint {
  return {
    folder,
    compose: readFileSync(join(folder, "docker-compose.yml"), "utf8"),
    config: readFileSync(join(folder, "template.toml"), "utf8"),
    meta: JSON.parse(readFileSync(join(folder, "meta.json"), "utf8")) as TemplateMeta,
  };
}

/** template.toml parsed by the library and version Dokploy v0.31.13 parses it with (`toml` 5.0.1). */
export function parseConfig(config: string): TemplateConfig {
  return parseToml(config) as TemplateConfig;
}

/** docker-compose.yml parsed by the library Dokploy parses it with (`yaml`). */
export function parseCompose(compose: string): ComposeFile {
  return parseYaml(compose) as ComposeFile;
}

/** The line of the template's service that names its image. */
const IMAGE_LINE = /^(\s+image:\s*)(\S+)\s*$/mu;

/** The image reference the template runs. */
export function imageOf(compose: string): string {
  const lines = compose.split("\n").filter((line) => IMAGE_LINE.test(line));
  const match = lines.length === 1 ? IMAGE_LINE.exec(lines[0] ?? "") : null;
  if (match?.[2] === undefined) throw new Error("The template's compose file names more or fewer than one image.");
  return match[2];
}

/**
 * The compose file with another image reference in place of the one it names, and nothing else changed: the trial
 * runs an image built on the test server, the published one not existing yet (docs/adr/0038).
 */
export function withImage(compose: string, image: string): string {
  imageOf(compose);
  if (!/^[a-z0-9][a-z0-9._/:@-]*$/u.test(image)) throw new Error("The image reference is not one.");
  return compose.replace(IMAGE_LINE, (_line, start: string) => `${start}${image}`);
}

/** What the "Import" of a compose service takes: the base64 of the compose file and template.toml, as Dokploy reads it. */
export function importPayload(blueprint: Blueprint, image: string): string {
  return Buffer.from(
    JSON.stringify({ compose: withImage(blueprint.compose, image), config: blueprint.config }),
    "utf8",
  ).toString("base64");
}
