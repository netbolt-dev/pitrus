import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  derivedDescription,
  editUrlOf,
  firstParagraph,
  GUIDES_FOLDER,
  guideAsServed,
  lastChangeOf,
  llmsTxt,
  OG_LOCALES,
  plainText,
  robotsTxt,
  searchedMarkdownOf,
  shorten,
  sourceFileOf,
} from "../.vitepress/metadata.ts";
import { LANGUAGES, REPOSITORY_BRANCH, REPOSITORY_URL, SITE_URL } from "../.vitepress/site.ts";

// What the site says of its pages beside their content: their descriptions, dates and sources, and the files it
// writes for crawlers and language models.
describe("the description of a page that gives none", () => {
  it("is its first paragraph of prose, after its frontmatter, title, comments, code and components", () => {
    const markdown = [
      "---",
      "sourceHash: 0123456789abcdef",
      "---",
      "",
      "<!-- A comment. -->",
      "",
      "# A title {#a-title}",
      "",
      "```sh",
      "not prose",
      "```",
      "",
      "<HowItWorks />",
      "",
      "Pitrus **restores** a [database](protect.md) to a `minute`,",
      "next to the original.",
      "",
      "A second paragraph.",
    ].join("\n");
    expect(firstParagraph(markdown)).toBe("Pitrus restores a database to a minute, next to the original.");
    expect(derivedDescription(markdown)).toBe("Pitrus restores a database to a minute, next to the original.");
  });

  it("skips the lists, tables and quotes that come before the prose", () => {
    expect(firstParagraph("# T\n\n- an item\n- another\n\n| a | b |\n\n> [!NOTE]\n> A note.\n\nThe prose.")).toBe(
      "The prose.",
    );
  });

  it("strips emphasis, images and tags, but keeps the underscores and stars inside words", () => {
    expect(plainText("An _emphasis_, a *star*, ![an image](a.png)<br>SUPPORTED_DOKPLOY_RELEASES and 2*3*4.")).toBe(
      "An emphasis, a star, SUPPORTED_DOKPLOY_RELEASES and 2*3*4.",
    );
  });

  it("is cut at the end of the last sentence that fits, or at a word with an ellipsis", () => {
    const sentence = "A first sentence that is rather long, with words enough to take some room.";
    const text = `${sentence} ${sentence} ${sentence}`;
    expect(shorten(text)).toBe(`${sentence} ${sentence}`);
    const long = "word ".repeat(60).trim();
    const cut = shorten(long);
    expect(cut.endsWith("word\u2026")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(160);
    expect(shorten("Short.")).toBe("Short.");
  });

  it("is found for every guide, each its own", () => {
    const guides = ["install", "protect", "restore", "switch-over", "security-model", "dokploy-versions"];
    const descriptions = guides.map((guide) =>
      derivedDescription(readFileSync(join(GUIDES_FOLDER, `${guide}.md`), "utf8")),
    );
    for (const description of descriptions) {
      expect(description.length).toBeGreaterThan(40);
      expect(description.length).toBeLessThanOrEqual(161);
    }
    expect(new Set(descriptions).size).toBe(descriptions.length);
  });
});

describe("the source of a page", () => {
  it("is the guide of docs/guides for an English guide, the page's own file otherwise", () => {
    expect(sourceFileOf({ relativePath: "guides/install.md", params: { guide: "install" } })).toBe(
      "docs/guides/install.md",
    );
    expect(sourceFileOf({ relativePath: "fr/guides/install.md" })).toBe("apps/site/src/fr/guides/install.md");
    expect(sourceFileOf({ relativePath: "guides/index.md" })).toBe("apps/site/src/guides/index.md");
    expect(sourceFileOf({ relativePath: "how-it-works.md" })).toBe("apps/site/src/how-it-works.md");
    expect(editUrlOf({ relativePath: "guides/restore.md", params: { guide: "restore" } })).toBe(
      `${REPOSITORY_URL}/edit/${REPOSITORY_BRANCH}/docs/guides/restore.md`,
    );
  });

  it("is dated by its last commit, and not at all when it has none", () => {
    const date = lastChangeOf("docs/guides/install.md");
    expect(date).toBeGreaterThan(Date.UTC(2026, 0, 1));
    expect(lastChangeOf("docs/guides/no-such-guide.md")).toBeUndefined();
  });
});

describe("the files for crawlers and language models", () => {
  it("robots.txt lets everything be read, and names the sitemap", () => {
    expect(robotsTxt()).toBe(`User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  });

  it("llms.txt follows llmstxt.org: a title, a summary, a paragraph, sections of links", () => {
    expect(
      llmsTxt("The summary.", "A paragraph.", {
        Guides: [{ title: "Install Pitrus", url: `${SITE_URL}/guides/install.md`, description: "How." }],
      }),
    ).toBe(
      `# Pitrus\n\n> The summary.\n\nA paragraph.\n\n## Guides\n\n- [Install Pitrus](${SITE_URL}/guides/install.md): How.\n`,
    );
  });

  it("a guide served as Markdown keeps its links to guides, and leads its other links to the repository", () => {
    const markdown = [
      "See [protect](protect.md#what-protecting-does), [the ADRs](../adr) and [the code](../../LICENSE).",
      "Outside: [Dokploy](https://dokploy.com), [here](#a-heading).",
      "In code: `[not](../adr)`.",
      "```md",
      "[kept](../adr)",
      "```",
      "[ref]: ../architecture.md",
    ].join("\n");
    expect(guideAsServed(markdown, "install").split("\n")).toEqual([
      `See [protect](protect.md#what-protecting-does), [the ADRs](${REPOSITORY_URL}/tree/${REPOSITORY_BRANCH}/docs/adr) and [the code](${REPOSITORY_URL}/blob/${REPOSITORY_BRANCH}/LICENSE).`,
      "Outside: [Dokploy](https://dokploy.com), [here](#a-heading).",
      "In code: `[not](../adr)`.",
      "```md",
      "[kept](../adr)",
      "```",
      `[ref]: ${REPOSITORY_URL}/blob/${REPOSITORY_BRANCH}/docs/architecture.md`,
    ]);
  });
});

describe("Open Graph", () => {
  it("has a locale for each language of the site", () => {
    expect(Object.keys(OG_LOCALES).sort()).toEqual(LANGUAGES.map((language) => language.code).sort());
    expect(OG_LOCALES.es).toBe("es_ES");
  });
});

describe("what the search indexes of a page", () => {
  it("is the guide of docs/guides for an English guide, whose page has no file of its own", () => {
    const install = readFileSync(join(GUIDES_FOLDER, "install.md"), "utf8");
    expect(searchedMarkdownOf("", "guides/install.md")).toBe(install);
  });

  it("is the text VitePress read for any other page, a translated guide among them", () => {
    expect(searchedMarkdownOf("# Installer Pitrus\n", "fr/guides/install.md")).toBe("# Installer Pitrus\n");
    expect(searchedMarkdownOf("# Guides\n", "guides/index.md")).toBe("# Guides\n");
    expect(searchedMarkdownOf("", "fr/guides/install.md")).toBe("");
    expect(searchedMarkdownOf("", "guides/no-such-guide.md")).toBe("");
  });
});
