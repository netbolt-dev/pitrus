// The pages of the built site (dist/), read from its files: what the tests visit, and what a link may lead to.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { LANGUAGES, PUBLISHED_LANGUAGES } from "../.vitepress/site.ts";

export const DIST = fileURLToPath(new URL("../dist", import.meta.url));

/** Each published language, with the code that prefixes its pages and the language its pages declare. */
export const PUBLISHED = LANGUAGES.filter((language) => PUBLISHED_LANGUAGES.includes(language.code));

/** The path a page is served at, from its file: index.html is its folder, the others lose ".html". */
function pathOf(file: string): string {
  return `/${file.replace(/(^|\/)index\.html$/u, "$1").replace(/\.html$/u, "")}`;
}

/** Every page of the built site, by its path, but the page of a missing address. */
export function builtPages(): string[] {
  const pages: string[] = [];
  const walk = (folder: string): void => {
    for (const name of readdirSync(join(DIST, folder)).sort()) {
      const file = folder === "" ? name : `${folder}/${name}`;
      if (statSync(join(DIST, file)).isDirectory()) {
        if (name !== "assets") {
          walk(file);
        }
      } else if (name.endsWith(".html") && file !== "404.html") {
        pages.push(pathOf(file));
      }
    }
  };
  walk("");
  return pages;
}

/** The language of a page, from its path. */
export function languageOfPath(path: string): (typeof PUBLISHED)[number] {
  const code = path.split("/")[1] ?? "";
  return PUBLISHED.find((language) => language.code === code) ?? LANGUAGES[0];
}

/** The built file of a path, if the site has one. */
export function fileOf(path: string): string | undefined {
  const clean = decodeURIComponent(path).replace(/\/$/u, "/index");
  const candidates = [`${clean}.html`, clean];
  return candidates
    .map((candidate) => join(DIST, candidate))
    .find((file) => existsSync(file) && statSync(file).isFile());
}

/** The identifiers a built page gives its elements: the targets its anchors may name. */
export function idsOf(file: string): Set<string> {
  return new Set([...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/gu)].map((match) => match[1] ?? ""));
}
