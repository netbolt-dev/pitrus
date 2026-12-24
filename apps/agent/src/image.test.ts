// The notices the agent's image ships (Dockerfile, docs/adr/0042): Pitrus's license and attribution, and the license
// text of every package the agent runs. The packages are those of the Dockerfile's own `pnpm deploy`, run here into a
// temporary folder.
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repository = fileURLToPath(new URL("../../..", import.meta.url));
const dockerfile = readFileSync(join(repository, "apps/agent/Dockerfile"), "utf8");
const dockerignore = readFileSync(join(repository, "apps/agent/Dockerfile.dockerignore"), "utf8");

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/iu;

/** The folder of each third-party package under a node_modules/ that pnpm deployed, once each. */
function deployedPackages(root: string): string[] {
  const store = join(root, "node_modules/.pnpm");
  const folders = new Set<string>();
  for (const entry of readdirSync(store)) {
    const modules = join(store, entry, "node_modules");
    if (entry === "node_modules" || !existsSync(modules)) continue;
    for (const name of readdirSync(modules)) {
      const names = name.startsWith("@") ? readdirSync(join(modules, name)).map((n) => `${name}/${n}`) : [name];
      for (const each of names) {
        const folder = join(modules, each);
        if (!each.startsWith("@pitrus/") && existsSync(join(folder, "package.json"))) {
          folders.add(realpathSync(folder));
        }
      }
    }
  }
  return [...folders].sort();
}

/** What a folder holds that runs on one platform only: a package made for some platforms, or a compiled file. */
function boundToAPlatform(root: string): string[] {
  // The first bytes of a program: ELF (Linux), Mach-O of 64 bits, of 32 bits and universal (macOS), and Windows.
  const compiled = /^(?:7f454c46|cffaedfe|cefaedfe|cafebabe|4d5a)/u;
  const found: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const start = Buffer.alloc(4);
    const file = openSync(path, "r");
    readSync(file, start, 0, 4, 0);
    closeSync(file);
    if (entry.name.endsWith(".node") || compiled.test(start.toString("hex"))) found.push(path);
    if (entry.name !== "package.json") continue;
    const { os, cpu, libc } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (os !== undefined || cpu !== undefined || libc !== undefined) found.push(path);
  }
  return found;
}

describe("the agent's image", () => {
  // The folder the Dockerfile gathers, by its own command.
  let out = "";
  let app = "";
  beforeAll(() => {
    const deploy = /^RUN pnpm (--filter @pitrus\/agent deploy .+) \/out$/mu.exec(dockerfile)?.[1] ?? "";
    out = mkdtempSync(join(tmpdir(), "pitrus-agent-deploy-"));
    app = join(out, "app");
    execFileSync("pnpm", [...deploy.split(" "), app], { cwd: repository, stdio: "pipe" });
  }, 120_000);
  afterAll(() => {
    rmSync(out, { recursive: true, force: true });
  });

  it("ships Pitrus's license and attribution", () => {
    expect(dockerfile).toMatch(/^COPY LICENSE NOTICE \/app\/$/mu);
    expect(dockerignore).toMatch(/^!LICENSE$/mu);
    expect(dockerignore).toMatch(/^!NOTICE$/mu);
  });

  it("ships the license file of every package the agent runs", () => {
    const packages = deployedPackages(app);
    expect(packages.length).toBeGreaterThan(5);
    const missing: string[] = [];
    for (const folder of packages) {
      if (!readdirSync(folder).some((file) => LICENSE_FILE.test(file))) {
        missing.push((JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { name: string }).name);
      }
    }
    // A package listed here has no license file: find where its text is, and ship it.
    expect(missing).toEqual([]);
  });

  it("gathers nothing made for one platform, since the machine that builds gathers it once for all of them", () => {
    expect(dockerfile).toMatch(/^FROM --platform=\$BUILDPLATFORM \$\{NODE_IMAGE\} AS build$/mu);
    // A file listed here runs on the platform it was made for only: gather it on each platform of the image.
    expect(boundToAPlatform(app).map((path) => relative(app, path))).toEqual([]);
  });
});
