// The notices the interface's image ships (Dockerfile, docs/adr/0042): Pitrus's license and attribution, the notices
// of what the interface bundles, fonts included, and the license text of every package the server runs. The packages
// are those of the Dockerfile's own `pnpm deploy`, run here into a temporary folder.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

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

describe("the interface's image", () => {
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
    const deploy = /^RUN pnpm (--filter @pitrus\/server deploy .+) \/out$/mu.exec(dockerfile)?.[1];
    expect(deploy).toBeDefined();
    const out = mkdtempSync(join(tmpdir(), "pitrus-server-deploy-"));
    try {
      execFileSync("pnpm", [...(deploy ?? "").split(" "), join(out, "app")], { cwd: repository, stdio: "pipe" });
      const packages = deployedPackages(join(out, "app"));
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
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});
