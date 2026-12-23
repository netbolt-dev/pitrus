import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { DESCRIPTION_LENGTH, frontmatterOf, GUIDES_FOLDER, SOURCE_FOLDER } from "../.vitepress/metadata.ts";
import { REPOSITORY_ROOT } from "../.vitepress/markdown.ts";

// A search result or the card of a shared link cuts a description past about 160 characters: the description a page
// gives itself in its frontmatter, in every language, stays within the length the site cuts the others to.
function markdownFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => join(folder, file));
}

describe("the description a page gives itself", () => {
  it("is at most 160 characters, in every language and every guide", () => {
    const files = [...markdownFiles(SOURCE_FOLDER), ...markdownFiles(GUIDES_FOLDER)];
    const described = files.filter((file) => typeof frontmatterOf(readFileSync(file, "utf8")).description === "string");
    const tooLong = described.flatMap((file) => {
      const description = String(frontmatterOf(readFileSync(file, "utf8")).description);
      return description.length > DESCRIPTION_LENGTH
        ? [`${relative(REPOSITORY_ROOT, file)}: ${String(description.length)} characters`]
        : [];
    });
    expect(described.length).toBeGreaterThan(12);
    expect(tooLong).toEqual([]);
  });
});
