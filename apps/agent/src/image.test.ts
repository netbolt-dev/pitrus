// The notices the agent's image ships (Dockerfile, docs/adr/0042): Pitrus's license and attribution, and the license
// text of every package the agent runs. The packages are those of the Dockerfile's own `pnpm deploy`, run here into a
// temporary folder.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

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

describe("the agent's image", () => {
  it("ships Pitrus's license and attribution", () => {
    expect(dockerfile).toMatch(/^COPY LICENSE NOTICE \/app\/$/mu);
    expect(dockerignore).toMatch(/^!LICENSE$/mu);
    expect(dockerignore).toMatch(/^!NOTICE$/mu);
  });

  it("ships the license file of every package the agent runs", () => {
    const deploy = /^RUN pnpm (--filter @pitrus\/agent deploy .+) \/out$/mu.exec(dockerfile)?.[1];
    expect(deploy).toBeDefined();
    const out = mkdtempSync(join(tmpdir(), "pitrus-agent-deploy-"));
    try {
      execFileSync("pnpm", [...(deploy ?? "").split(" "), join(out, "app")], { cwd: repository, stdio: "pipe" });
      const packages = deployedPackages(join(out, "app"));
      expect(packages.length).toBeGreaterThan(5);
      const missing: string[] = [];
      for (const folder of packages) {
        if (!readdirSync(folder).some((file) => LICENSE_FILE.test(file))) {
          missing.push((JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { name: string }).name);
        }
      }
      // A package listed here has no license file: find where its text is, and ship it.
      expect(missing).toEqual([]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});
