import { readFileSync } from "node:fs";

import { createMarkdownRenderer } from "vitepress";
import { describe, expect, it } from "vitest";

import { TEXTS } from "../.vitepress/i18n/index.ts";
import {
  CALLOUTS,
  calloutTitle,
  calloutTitles,
  linkBase,
  localLink,
  permalink,
  rewriteLink,
  slugify,
} from "../.vitepress/markdown.ts";
import { LANGUAGES, REPOSITORY_URL } from "../.vitepress/site.ts";
import { INTERFACE_STYLESHEET, pageBackgrounds, tokensStylesheet } from "../.vitepress/tokens.ts";

describe("the anchors of the headings", () => {
  it("follow GitHub, so that the links of the guides hold on the site", () => {
    expect(slugify("5. Enter the storage of the backups")).toBe("5-enter-the-storage-of-the-backups");
    expect(slugify("1. Give the database to Pitrus's member")).toBe("1-give-the-database-to-pitruss-member");
    expect(slugify("Before you start: was the lost server read?")).toBe("before-you-start-was-the-lost-server-read");
    expect(slugify("Réglages de l'accès")).toBe("réglages-de-laccès");
  });
});

/**
 * The site's options of the renderer that the tests need. VitePress keeps the first renderer it creates and returns
 * it to each later call, whatever its options: every test passes the same.
 */
const RENDERER = { anchor: { slugify, permalink }, config: calloutTitles };

describe("the links of the headings to themselves", () => {
  it("are named in their page's language, the heading's code included, as VitePress draws them", async () => {
    const md = await createMarkdownRenderer(".", RENDERER);
    const page = "## Restore with `psql`\n\nText.";
    const french = await md.renderAsync(page, { relativePath: "fr/guides/restore.md" });
    expect(french).toContain(
      '<h2 id="restore-with-psql" tabindex="-1">Restore with <code>psql</code> <a class="header-anchor" ' +
        'href="#restore-with-psql" aria-label="Lien permanent vers «\u00a0Restore with psql\u00a0»">&#8203;</a></h2>',
    );
    const english = await md.renderAsync(page, { relativePath: "guides/restore.md" });
    expect(english).toContain('aria-label="Permalink to “Restore with psql”"');
  });

  it("have a name in every language, which holds the heading", () => {
    for (const language of LANGUAGES) {
      expect(TEXTS[language.code].theme.permalink).toContain("{title}");
      expect(TEXTS[language.code].theme.copyCode.trim()).not.toBe("");
      expect(TEXTS[language.code].theme.copied.trim()).not.toBe("");
    }
  });
});

describe("the links that leave the site", () => {
  it("lead from a guide, in any language, to the repository on GitHub", () => {
    expect(rewriteLink("../../SECURITY.md", "guides/security-model.md")).toBe(
      `${REPOSITORY_URL}/blob/main/SECURITY.md`,
    );
    expect(rewriteLink("../adr", "fr/guides/security-model.md")).toBe(`${REPOSITORY_URL}/tree/main/docs/adr`);
    expect(rewriteLink("../architecture.md#6-security", "guides/install.md")).toBe(
      `${REPOSITORY_URL}/blob/main/docs/architecture.md#6-security`,
    );
  });

  it("leave to the site the links between guides, the anchors and the addresses", () => {
    expect(rewriteLink("protect.md", "guides/install.md")).toBeUndefined();
    expect(rewriteLink("#5-enter-the-storage-of-the-backups", "guides/install.md")).toBeUndefined();
    expect(rewriteLink("https://age-encryption.org", "guides/security-model.md")).toBeUndefined();
    expect(rewriteLink("../architecture.md", "how-it-works.md")).toBeUndefined();
  });

  it("take the scheme repo: from any page", () => {
    expect(rewriteLink("repo:docs/architecture.md", "how-it-works.md")).toBe(
      `${REPOSITORY_URL}/blob/main/docs/architecture.md`,
    );
  });

  it("take the scheme github: for the pages of the repository that are not files, and no other", () => {
    expect(rewriteLink("github:discussions", "support.md")).toBe(`${REPOSITORY_URL}/discussions`);
    expect(rewriteLink("github:issues/new", "fr/support.md")).toBe(`${REPOSITORY_URL}/issues/new`);
    expect(() => rewriteLink("github:wiki", "support.md")).toThrow("Unknown page of the repository");
  });

  it("fail the build on a path the repository does not hold", () => {
    expect(() => rewriteLink("../../NOWHERE.md", "guides/install.md")).toThrow("Dead link to the repository");
    expect(() => rewriteLink("../../../outside", "guides/install.md")).toThrow("Dead link to the repository");
  });

  it("know a guide by its folder in any language", () => {
    expect(linkBase("guides/install.md")).toBe("docs/guides");
    expect(linkBase("es/guides/install.md")).toBe("docs/guides");
    expect(linkBase("fr/index.md")).toBeUndefined();
  });
});

describe("the tokens of the interface", () => {
  it("are read from its stylesheet: light on :root, dark on .dark", () => {
    const css = tokensStylesheet(readFileSync(INTERFACE_STYLESHEET, "utf8"));
    expect(css).toMatch(/:root \{[^}]*--accent: #e8731f;[^}]*--bg: #faf9f7;/u);
    expect(css).toMatch(/\.dark \{[^}]*--bg: #0d0c0b;/u);
    expect(css).not.toContain("font-size");
  });

  it("give the page's background of each theme, for the colour of a browser's bar", () => {
    expect(pageBackgrounds(readFileSync(INTERFACE_STYLESHEET, "utf8"))).toEqual({ light: "#faf9f7", dark: "#0d0c0b" });
  });

  it("refuse a stylesheet whose themes differ, rather than drift from it", () => {
    const sheet = ':root { --a: 1; } :root[data-theme="dark"] { --b: 1; } :root[data-theme="light"] { --c: 1; }';
    expect(() => tokensStylesheet(sheet)).toThrow("do not define the same custom properties");
    expect(() => tokensStylesheet(":root { --a: 1; }")).toThrow("lacks one of the rules");
  });
});

describe("the links of a translation", () => {
  it("lead to the pages of its language", () => {
    expect(localLink("/guides/install", "fr/index.md")).toBe("/fr/guides/install");
    expect(localLink("/security#report-a-vulnerability", "es/guides/index.md")).toBe(
      "/es/security#report-a-vulnerability",
    );
  });

  it("stay as they are on an English page, and for what is not a path of the site", () => {
    expect(localLink("/guides/install", "index.md")).toBeUndefined();
    expect(localLink("/guides/install", "guides/index.md")).toBeUndefined();
    expect(localLink("https://pgbackrest.org/", "fr/comparison.md")).toBeUndefined();
    expect(localLink("protect.md", "es/guides/install.md")).toBeUndefined();
    expect(localLink("#install", "es/index.md")).toBeUndefined();
  });
});

describe("the callouts of the guides", () => {
  it("take the title of their page's language, English outside a language's folder", () => {
    expect(calloutTitle("WARNING", "guides/install.md")).toBe(TEXTS.en.callouts.warning);
    expect(calloutTitle("WARNING", "fr/guides/install.md")).toBe(TEXTS.fr.callouts.warning);
    expect(calloutTitle("note", "es/guides/restore.md")).toBe(TEXTS.es.callouts.note);
    expect(calloutTitle("Caution", "fr/index.md")).toBe(TEXTS.fr.callouts.caution);
    expect(calloutTitle("TIP", "es/guides/alerts.md")).toBe(TEXTS.es.callouts.tip);
    expect(calloutTitle("DETAILS", "guides/install.md")).toBeUndefined();
  });

  it("have a title in every language, for each of GitHub's five alerts", () => {
    for (const language of LANGUAGES) {
      for (const callout of CALLOUTS) {
        expect(TEXTS[language.code].callouts[callout].trim()).not.toBe("");
      }
    }
  });

  it("are rendered by VitePress with that title, and keep a title the page gives", async () => {
    const md = await createMarkdownRenderer(".", RENDERER);
    const page = ["> [!WARNING]", "> Keep the file.", "", "> [!NOTE] Own title", "> Text.", "", "> A quote."].join(
      "\n",
    );
    const french = await md.renderAsync(page, { relativePath: "fr/guides/install.md" });
    expect(french).toContain(
      `<div class="warning custom-block github-alert"><p class="custom-block-title">${TEXTS.fr.callouts.warning}</p>`,
    );
    expect(french).toContain('<p class="custom-block-title">Own title</p>');
    expect(french).toContain("<blockquote>");
    const english = await md.renderAsync(page, { relativePath: "guides/install.md" });
    expect(english).toContain(`<p class="custom-block-title">${TEXTS.en.callouts.warning}</p>`);
    expect(english).toContain("<p>Keep the file.</p>");
  });
});
