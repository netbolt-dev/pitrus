// The release notes, as release-please writes them in CHANGELOG.md at the root of the repository, rendered for the
// page of the release notes, and the latest release, for the home page. Empty until the first release.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createMarkdownRenderer, defineLoader } from "vitepress";

import { latestRelease, type Release } from "../.vitepress/theme/releases.ts";

export interface ReleaseNotes {
  /** The notes in HTML, without their title; empty before the first release. */
  html: string;
  /** The latest release, or null before the first. */
  latest: Release | null;
}

declare const data: ReleaseNotes;
export { data };

export default defineLoader({
  watch: ["../../../CHANGELOG.md"],
  async load(files: string[]): Promise<ReleaseNotes> {
    const [file] = files;
    if (file === undefined) {
      return { html: "", latest: null };
    }
    const changelog = readFileSync(file, "utf8");
    const markdown = await createMarkdownRenderer(fileURLToPath(new URL(".", import.meta.url)), { emoji: false });
    const notes = changelog.replace(/^# .*\n/u, "");
    return { html: markdown.render(notes), latest: latestRelease(changelog) ?? null };
  },
});
