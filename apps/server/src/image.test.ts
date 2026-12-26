// The notices the interface's image ships (Dockerfile, docs/adr/0042): Pitrus's license and attribution, the notices
// of what the interface bundles, fonts included, and the license text of every package the server runs. The packages
// are those of the Dockerfile's own `pnpm deploy`, run here into a temporary folder.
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
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repository = fileURLToPath(new URL("../../..", import.meta.url));
const dockerfile = readFileSync(join(repository, "apps/server/Dockerfile"), "utf8");
const dockerignore = readFileSync(join(repository, "apps/server/Dockerfile.dockerignore"), "utf8");

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/iu;

// The packages that hold no license file, and where their text is in the image.
const ELSEWHERE: Record<string, (folder: string, license: string | undefined) => boolean> = {
  // MIT, its text in its readme.
  "cookie-signature": (folder) => readFileSync(join(folder, "Readme.md"), "utf8").includes("Permission is hereby"),
  "@tokenizer/token": (folder) => readFileSync(join(folder, "README.md"), "utf8").includes("Permission is hereby"),
  // The Apache License 2.0, whose text is the image's LICENSE.
  "drizzle-orm": (_folder, license) => license === "Apache-2.0",
};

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

/**
 * The names of texts: Node.js and people read them, and no compiled file runs under one. They are nearly all of the
 * 58,000 files of the image, whose opening alone takes seconds.
 */
const TEXTS = new Set(".js .cjs .mjs .ts .cts .mts .map .json .md .markdown .txt .html .yml .yaml .sql".split(" "));

/**
 * What a folder holds that runs on one platform only: a package made for some platforms, or a compiled file, known by
 * its first bytes whatever its name, unless it is a text's.
 */
function boundToAPlatform(root: string): string[] {
  // The first bytes of a program: ELF (Linux), Mach-O of 64 bits, of 32 bits and universal (macOS), and Windows.
  const compiled = /^(?:7f454c46|cffaedfe|cefaedfe|cafebabe|4d5a)/u;
  const found: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (!TEXTS.has(extname(entry.name))) {
      const start = Buffer.alloc(4);
      const file = openSync(path, "r");
      readSync(file, start, 0, 4, 0);
      closeSync(file);
      if (entry.name.endsWith(".node") || compiled.test(start.toString("hex"))) found.push(path);
    }
    if (entry.name !== "package.json") continue;
    const { os, cpu, libc } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (os !== undefined || cpu !== undefined || libc !== undefined) found.push(path);
  }
  return found;
}

describe("the interface's image", () => {
  // The folder the Dockerfile gathers, by its own command.
  let out = "";
  let app = "";
  beforeAll(() => {
    const deploy = /^RUN pnpm (--filter @pitrus\/server deploy .+) \/out$/mu.exec(dockerfile)?.[1] ?? "";
    out = mkdtempSync(join(tmpdir(), "pitrus-server-deploy-"));
    app = join(out, "app");
    execFileSync("pnpm", [...deploy.split(" "), app], { cwd: repository, stdio: "pipe" });
  }, 120_000);
  afterAll(() => {
    rmSync(out, { recursive: true, force: true });
  });

  it("ships Pitrus's license and attribution, and the notices of the interface", () => {
    expect(dockerfile).toMatch(/^COPY LICENSE NOTICE \/app\/$/mu);
    expect(dockerignore).toMatch(/^!LICENSE$/mu);
    expect(dockerignore).toMatch(/^!NOTICE$/mu);
    // The build of the interface writes the notices of what it bundles, fonts included, into its dist/, which the
    // end-to-end tests check it serves.
    expect(dockerfile).toMatch(/^COPY --from=build \/src\/apps\/web\/dist \/app\/web$/mu);
    expect(readFileSync(join(repository, "apps/web/vite.config.ts"), "utf8")).toContain("thirdPartyLicenses()");
  });

  it("ships the license text of every package the server runs", () => {
    const packages = deployedPackages(app);
    expect(packages.length).toBeGreaterThan(50);
    const missing: string[] = [];
    for (const folder of packages) {
      const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
        name: string;
        license?: string;
      };
      const covered =
        readdirSync(folder).some((file) => LICENSE_FILE.test(file)) ||
        (ELSEWHERE[manifest.name]?.(folder, manifest.license) ?? false);
      if (!covered) missing.push(manifest.name);
    }
    // A package listed here has no license text in the image: find where its text is, and ship it.
    expect(missing).toEqual([]);
  });

  it("gathers nothing made for one platform, since the machine that builds gathers it once for all of them", () => {
    expect(dockerfile).toMatch(/^FROM --platform=\$BUILDPLATFORM \$\{NODE_IMAGE\} AS build$/mu);
    // A file listed here runs on the platform it was made for only: gather it on each platform of the image.
    expect(boundToAPlatform(app).map((path) => relative(app, path))).toEqual([]);
  });
});
