// Checks the translations of the site, or marks some as up to date with their English source (docs/adr/0051).
//
//   pnpm --filter @pitrus/site translations
//     Fails, naming each file, when a published language lacks a translation, when one is behind its English source,
//     or when one changed what it must keep (code, commands, link targets, anchors). The languages not published yet
//     are checked on the files they have. `pnpm check` runs it.
//
//   pnpm --filter @pitrus/site translations:mark <translation>...
//     Records in each translation the hash of its source as it is now: run it once the change of the source is
//     translated, never to silence the check. Paths from the root of the repository or from apps/site.
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LANGUAGES, PUBLISHED_LANGUAGES } from "../.vitepress/site.ts";
import { languageProblems, SITE, sourceHash, translatables, withHash } from "./translation-rules.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function check(): number {
  const problems = LANGUAGES.filter((language) => language.code !== "en").flatMap((language) =>
    languageProblems(ROOT, language.code, PUBLISHED_LANGUAGES.includes(language.code)),
  );
  if (problems.length === 0) {
    console.log("The translations are complete and up to date with their English sources.");
    return 0;
  }
  console.error(`The translations of the site need work (CONTRIBUTING.md, "Translations"):\n`);
  for (const problem of problems) {
    console.error(`- ${problem}`);
  }
  return 1;
}

function mark(files: string[]): number {
  const all = LANGUAGES.filter((language) => language.code !== "en").flatMap((language) =>
    translatables(ROOT, language.code),
  );
  for (const file of files) {
    const path = relative(
      ROOT,
      resolve(file.startsWith(SITE) || file.startsWith("docs/") ? ROOT : process.cwd(), file),
    );
    const entry = all.find((candidate) => candidate.translation === path);
    if (entry === undefined) {
      console.error(`${file}: not a translation of the site.`);
      return 1;
    }
    const hash = sourceHash(readFileSync(join(ROOT, entry.source), "utf8"));
    writeFileSync(join(ROOT, path), withHash(readFileSync(join(ROOT, path), "utf8"), entry.kind, hash));
    console.log(`${path}: marked up to date with ${entry.source}.`);
  }
  return 0;
}

const [command, ...rest] = process.argv.slice(2);
process.exitCode = command === "mark" ? mark(rest) : check();
