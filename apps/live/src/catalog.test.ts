import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  type Blueprint,
  BLUEPRINT,
  imageOf,
  importPayload,
  parseCompose,
  parseConfig,
  readBlueprint,
  TEMPLATE_ID,
  withImage,
} from "./catalog.js";

// The rules of the catalog of Dokploy, each checked on the template (catalog/dokploy/README.md lists them with their
// sources): R1 to R13 come from the repository Dokploy/templates at 21888459 (README.md, CONTRIBUTING.md, AGENTS.md,
// .github/copilot-instructions.md, build-scripts/generate-meta.js, build-scripts/validate-docker-compose.ts,
// build-scripts/validate-template.ts, .github/workflows/validate.yml), R14 to R17 from how Dokploy v0.31.13 reads a
// template (packages/server/src/templates), and from Pitrus (docs/adr/0038).

const blueprint = readBlueprint();
const compose = parseCompose(blueprint.compose);
const config = parseConfig(blueprint.config);
const services = compose.services ?? {};
const service = services[TEMPLATE_ID] ?? {};

/** Every `${...}` of a text. */
const references = (text: string): string[] => [...text.matchAll(/\$\{([^}]+)\}/gu)].map((match) => match[1] ?? "");

/** The helpers of Dokploy v0.31.13 (processValue, packages/server/src/templates/processors.ts). */
const HELPERS =
  /^(domain|base64(:\d+)?|password(:\d+)?|hash(:\d+)?|uuid|timestamps?(ms)?(:.+)?|randomPort|jwt(:.+)?|username|email)$/u;

/** The env entries of template.toml, as KEY=VALUE. */
function envEntries(): string[] {
  const env = config.config?.env;
  if (!Array.isArray(env)) throw new Error("config.env is an array of KEY=VALUE.");
  return env.map(String);
}

describe("the catalog template of Dokploy", () => {
  it("R1: lives in a folder named as its id, in lowercase with hyphens", () => {
    expect(basename(blueprint.folder)).toBe(TEMPLATE_ID);
    expect(blueprint.meta.id).toBe(basename(blueprint.folder));
    expect(TEMPLATE_ID).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
  });

  it("R2: holds docker-compose.yml, template.toml, meta.json and its logo, and nothing else", () => {
    expect(readdirSync(BLUEPRINT).sort()).toEqual(
      ["docker-compose.yml", "meta.json", "template.toml", blueprint.meta.logo].sort(),
    );
  });

  it("R3: describes itself in meta.json, one object with every field, and the links' three keys", () => {
    const meta = blueprint.meta as unknown as Record<string, unknown>;
    expect(Array.isArray(meta)).toBe(false);
    for (const field of ["id", "name", "version", "description", "links", "logo", "tags"]) {
      expect(meta[field], field).not.toBeUndefined();
      expect(meta[field], field).not.toBe("");
      expect(meta[field], field).not.toBeNull();
    }
    expect(Object.keys(blueprint.meta.links).sort()).toEqual(["docs", "github", "website"]);
    expect(blueprint.meta.tags.length).toBeGreaterThan(0);
    for (const tag of blueprint.meta.tags) expect(tag).toMatch(/^[a-z0-9-]+$/u);
    // One or two sentences.
    expect(blueprint.meta.description.split(/[.!?](?:\s|$)/u).filter((part) => part.trim() !== "").length).toBeLessThan(
      3,
    );
  });

  it("R4: its logo is an SVG, the logo of Pitrus", () => {
    expect(blueprint.meta.logo).toMatch(/\.svg$/u);
    const logo = readFileSync(join(BLUEPRINT, blueprint.meta.logo), "utf8");
    const own = readFileSync(fileURLToPath(new URL("../../../docs/logo/pitrus.svg", import.meta.url)), "utf8");
    expect(logo).toBe(own);
  });

  it("R5: has no top-level version, no container name, no network, no published port", () => {
    expect(compose).not.toHaveProperty("version");
    expect(compose).not.toHaveProperty("networks");
    for (const [name, definition] of Object.entries(services)) {
      expect(definition, name).not.toHaveProperty("container_name");
      expect(definition, name).not.toHaveProperty("networks");
      expect(definition, name).not.toHaveProperty("ports");
      expect(definition, name).not.toHaveProperty("network_mode");
    }
    expect(service.expose).toEqual(["3000"]);
  });

  it("R6: names its one service as the folder, in lowercase without underscores", () => {
    expect(Object.keys(services)).toEqual([TEMPLATE_ID]);
  });

  it("R7: restarts its service, and keeps its data in a named volume, never a path of the host", () => {
    expect(service.restart).toBe("unless-stopped");
    const volumes = service.volumes as string[];
    expect(volumes).toEqual(["pitrus-data:/var/lib/pitrus"]);
    for (const volume of volumes) expect(isAbsolute(volume.split(":")[0] ?? "")).toBe(false);
    expect(Object.keys(compose.volumes ?? {})).toEqual(["pitrus-data"]);
  });

  it("R8: pins its image to the version of meta.json and to a digest, never latest", () => {
    const image = imageOf(blueprint.compose);
    const match = /^(?<name>[a-z0-9][a-z0-9._/-]*):(?<tag>[\w.-]+)@sha256:(?<digest>[a-f0-9]{64})$/u.exec(image);
    expect(match?.groups?.tag).toBe(blueprint.meta.version);
    expect(image).not.toMatch(/:latest\b/u);
    expect(blueprint.meta.version).toMatch(/^\d+\.\d+\.\d+$/u);
  });

  it("R9: has a [config] section, and a domain on its service's port with a generated host", () => {
    expect(config.config).toBeDefined();
    const domains = config.config?.domains ?? [];
    expect(domains).toHaveLength(1);
    const domain = domains[0] ?? {};
    expect(domain.serviceName).toBe(TEMPLATE_ID);
    expect(domain.port).toBe(3000);
    expect(domain.host).toBe("${main_domain}");
    expect(config.variables?.main_domain).toBe("${domain}");
  });

  it("R10: gives its environment as an array of KEY=VALUE, and its mounts with a path and a content", () => {
    for (const entry of envEntries()) expect(entry).toMatch(/^[A-Z][A-Z0-9_]*=/u);
    for (const mount of config.config?.mounts ?? []) {
      expect(typeof mount.filePath).toBe("string");
      expect(typeof mount.content).toBe("string");
    }
  });

  it("R11: uses only Dokploy's helpers and its own variables, and asks the person for nothing", () => {
    const variables = config.variables ?? {};
    for (const value of Object.values(variables)) expect(typeof value).toBe("string");
    const texts = [...Object.values(variables).map(String), ...envEntries(), String(config.config?.domains?.[0]?.host)];
    for (const reference of texts.flatMap(references)) {
      expect(HELPERS.test(reference) || reference in variables, reference).toBe(true);
    }
  });

  it("R12: gives the address of the service over HTTP, as the generated domain is served", () => {
    expect(envEntries()).toContain("PITRUS_ORIGIN=http://${main_domain}");
  });

  it("R13: is open source", () => {
    const license = readFileSync(fileURLToPath(new URL("../../../LICENSE", import.meta.url)), "utf8");
    expect(license).toContain("Apache License");
  });

  it("R14: generates its secrets with randomBytes, never with ${password}, which draws on Math.random()", () => {
    const texts = [...Object.values(config.variables ?? {}).map(String), ...envEntries()];
    for (const text of texts) expect(text).not.toMatch(/\$\{password/u);
    expect(config.variables?.setup_token).toBe("${hash:64}");
    expect(envEntries()).toContain("PITRUS_SETUP_TOKEN=${setup_token}");
  });

  it("R15: holds no secret in clear, and sets each variable its compose file reads", () => {
    const set = new Set(envEntries().map((entry) => entry.slice(0, entry.indexOf("="))));
    for (const entry of envEntries()) {
      const name = entry.slice(0, entry.indexOf("="));
      const value = entry.slice(entry.indexOf("=") + 1);
      if (/TOKEN|PASSWORD|SECRET|KEY/u.test(name)) expect(references(value).length, name).toBeGreaterThan(0);
    }
    for (const name of references(blueprint.compose)) expect(set.has(name), name).toBe(true);
  });

  it("R16: installs the interface alone, which trusts only the proxy of Dokploy", () => {
    const environment = service.environment as string[];
    expect(environment).toContain("PITRUS_TRUST_PROXY=dokploy-traefik");
    // The image of the agents is set in the interface's image, the agent of the same release (docs/adr/0038).
    expect(Object.keys(services)).toEqual([TEMPLATE_ID]);
    for (const name of [
      "PITRUS_AGENT_IMAGE",
      "PITRUS_ALLOW_LOOPBACK_ADDRESSES",
      "PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS",
      "PITRUS_DOKPLOY_CREATION_LOCK",
    ]) {
      expect(blueprint.compose + blueprint.config).not.toContain(name);
    }
  });

  it("R17: names the interface's image of a release, by its version and its digest", () => {
    const [name, digest] = imageOf(blueprint.compose).split("@sha256:");
    expect(name).toBe(`ghcr.io/netbolt-dev/pitrus-server:${blueprint.meta.version}`);
    // Never the zeros that stood for it before the first release.
    expect(digest).toMatch(/^(?!0{64}$)[0-9a-f]{64}$/u);
    expect(blueprint.meta.links).toEqual({
      github: "https://github.com/netbolt-dev/pitrus",
      website: "https://pitrus.dev",
      docs: "https://pitrus.dev/guides/",
    });
  });
});

describe("the import of the template for a trial", () => {
  const built = "shared-server-image-0123456789ab-k3j2h1:latest";

  it("changes the image reference of its service and nothing else", () => {
    const changed = withImage(blueprint.compose, built);
    expect(imageOf(changed)).toBe(built);
    const before = blueprint.compose.split("\n");
    const after = changed.split("\n");
    expect(after.filter((line, index) => line !== before[index])).toEqual([`    image: ${built}`]);
  });

  it("gives Dokploy the compose file and template.toml as they are, in base64", () => {
    const payload = JSON.parse(Buffer.from(importPayload(blueprint, built), "base64").toString("utf8")) as Blueprint;
    expect(payload.config).toBe(blueprint.config);
    expect(payload.compose).toBe(withImage(blueprint.compose, built));
  });

  it("refuses what is not an image reference", () => {
    expect(() => withImage(blueprint.compose, "image\n    privileged: true")).toThrow(/not one/u);
    expect(() => withImage("services: {}\n", built)).toThrow(/one image/u);
  });

  it("finds the template where the trial reads it", () => {
    expect(existsSync(join(BLUEPRINT, "template.toml"))).toBe(true);
  });
});
