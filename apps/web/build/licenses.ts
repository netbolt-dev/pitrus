// The notices of the code that the build bundles into the interface: each package from node_modules whose modules or
// files (the fonts) end up in dist/, with its name, version, license and the text of its license files, in one file
// served next to the interface. Pitrus's own packages are left out: the repository holds their license.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Plugin } from "vite";

export const LICENSES_FILE = "THIRD-PARTY-LICENSES.txt";

interface Manifest {
  name?: string;
  version?: string;
  license?: string;
  homepage?: string;
}

const NOTICE_FILE = /^(licen[cs]e|copying|notice|ofl)([.-].*)?$/iu;

/** The folder of the package that holds a module, from its path, or undefined outside node_modules. */
export function packageRoot(id: string): string | undefined {
  const path = id.replace(/^\0/u, "").replace(/[?#].*$/u, "");
  const marker = "/node_modules/";
  const at = path.lastIndexOf(marker);
  if (at === -1) {
    return undefined;
  }
  const rest = path.slice(at + marker.length).split("/");
  const name = rest[0]?.startsWith("@") ? rest.slice(0, 2) : rest.slice(0, 1);
  return path.slice(0, at + marker.length) + name.join("/");
}

/** The notice of one package: its name, version and license, then the text of its license files. */
function notice(root: string): { name: string; text: string } {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Manifest;
  const name = manifest.name ?? root;
  const files = readdirSync(root)
    .filter((file) => NOTICE_FILE.test(file))
    .sort();
  const texts = files.map((file) => readFileSync(join(root, file), "utf8").trim());
  const head = [
    `${name} ${manifest.version ?? ""}`.trim(),
    `License: ${manifest.license ?? "not stated"}`,
    ...(manifest.homepage ? [`Home: ${manifest.homepage}`] : []),
  ];
  const body = texts.length > 0 ? texts.join("\n\n") : "(The package holds no license file.)";
  return { name, text: `${head.join("\n")}\n\n${body}` };
}

/** What an output of the build holds: a chunk its modules, an asset the files it was made from. */
export type BundleOutput =
  | { type: "chunk"; modules: Record<string, { renderedLength: number }> }
  | { type: "asset"; originalFileNames: readonly string[] };

/**
 * The sources whose code or files end up in dist/: the modules of each chunk that left code in it, and the files of
 * each asset (the fonts). A module the build read and then dropped entirely (a development tool that only a
 * development build calls, such as @vue/devtools-api) is left out, as is a module whose code was all tree-shaken.
 */
export function bundledSources(outputs: Iterable<BundleOutput>): string[] {
  const sources: string[] = [];
  for (const output of outputs) {
    if (output.type === "chunk") {
      for (const [id, module] of Object.entries(output.modules)) {
        if (module.renderedLength > 0) {
          sources.push(id);
        }
      }
    } else {
      sources.push(...output.originalFileNames);
    }
  }
  return sources;
}

/** Writes the notices of the bundled packages into dist/, as LICENSES_FILE. */
export function thirdPartyLicenses(): Plugin {
  return {
    name: "pitrus-third-party-licenses",
    apply: "build",
    generateBundle(_options, bundle) {
      const sources = bundledSources(Object.values(bundle));
      // One notice per package and version: pnpm reaches the same package by more than one path.
      const notices = new Map<string, { name: string; text: string }>();
      for (const source of sources) {
        const root = packageRoot(source);
        if (root && existsSync(join(root, "package.json"))) {
          const entry = notice(root);
          notices.set(entry.text.split("\n")[0] ?? root, entry);
        }
      }
      const sorted = [...notices.values()]
        .filter((entry) => !entry.name.startsWith("@pitrus/"))
        .sort((a, b) => a.name.localeCompare(b.name));
      const rule = "-".repeat(80);
      const source = [
        "Pitrus's web interface bundles the following software, under the licenses below.",
        ...sorted.map((entry) => `${rule}\n${entry.text}`),
      ].join("\n\n");
      this.emitFile({ type: "asset", fileName: LICENSES_FILE, source: `${source}\n` });
    },
  };
}
