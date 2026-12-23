// What the site says about its pages beside their content: the description of a page that gives none, the date it
// last changed, the address of its source, the texts of the share image, and the files written for crawlers and
// language models (robots.txt, llms.txt, the guides as Markdown). Pure functions over the files of the repository,
// called by config.ts, scripts/share-images.ts and the tests.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import { REPOSITORY_ROOT, rewriteLink } from "./markdown.ts";
import { type LanguageCode, REPOSITORY_BRANCH, REPOSITORY_URL, SITE_URL } from "./site.ts";

/** The folder of the pages of the site. */
export const SOURCE_FOLDER = join(REPOSITORY_ROOT, "apps/site/src");

/** The folder of the guides, served by the dynamic route src/guides/[guide].md. */
export const GUIDES_FOLDER = join(REPOSITORY_ROOT, "docs/guides");

/** The locale of each language for Open Graph, which wants a region: the one of the language's `lang` or its main one. */
export const OG_LOCALES: Record<LanguageCode, string> = {
  en: "en_US",
  fr: "fr_FR",
  es: "es_ES",
};

/** The longest description a search engine shows whole, about. */
export const DESCRIPTION_LENGTH = 160;

/** The part of a page's address after its language: "guides/install.md" for "fr/guides/install.md". */
export interface PageSource {
  relativePath: string;
  params?: Record<string, unknown>;
}

/** The guide an English page of the dynamic route serves, or undefined for any other page. */
export function englishGuideOf(page: PageSource): string | undefined {
  const guide = page.params?.guide;
  return typeof guide === "string" && page.relativePath === `guides/${guide}.md` ? guide : undefined;
}

/**
 * The Markdown the search indexes for a page: the text VitePress read from the page's file, or, for an English guide,
 * whose page src/guides/<name>.md exists only through the dynamic route (VitePress reads nothing there), the guide of
 * docs/guides it serves.
 */
export function searchedMarkdownOf(read: string, relativePath: string): string {
  const guide = read === "" ? /^guides\/([^/]+)\.md$/u.exec(relativePath)?.[1] : undefined;
  const file = guide === undefined ? undefined : join(GUIDES_FOLDER, `${guide}.md`);
  return file !== undefined && existsSync(file) ? readFileSync(file, "utf8") : read;
}

/**
 * The file of the repository a page is written in, from its root: the guide of docs/guides for an English guide (the
 * route's own file, src/guides/[guide].md, holds none of its text), the page's own file under apps/site/src otherwise.
 */
export function sourceFileOf(page: PageSource): string {
  const guide = englishGuideOf(page);
  return guide === undefined ? `apps/site/src/${page.relativePath}` : `docs/guides/${guide}.md`;
}

/** The address at which the repository offers to change a page's source. */
export function editUrlOf(page: PageSource): string {
  return `${REPOSITORY_URL}/edit/${REPOSITORY_BRANCH}/${sourceFileOf(page)}`;
}

/**
 * When a file of the repository last changed, in milliseconds, from git; undefined when git fails or the file was
 * never committed, so that a page shows no date rather than a wrong one. A shallow clone dates every file to its one
 * commit: the workflow that publishes the site fetches the whole history.
 */
export function lastChangeOf(file: string): number | undefined {
  try {
    const output = execFileSync("git", ["log", "-1", "--format=%ct", "--", file], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const seconds = Number(output);
    return output === "" || !Number.isFinite(seconds) ? undefined : seconds * 1000;
  } catch {
    return undefined;
  }
}

/** A Markdown file without its frontmatter. */
function withoutFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "");
}

/** The frontmatter of a Markdown file, parsed; an empty object when it has none. */
export function frontmatterOf(markdown: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(markdown);
  const data: unknown = match === null ? {} : parse(match[1] ?? "");
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
}

/** Whether a line opens a block that is not prose: a heading, a list, a table, a quote, code, HTML or a component. */
function isProse(line: string): boolean {
  return !/^\s*(?:#|[-*+]\s|\d+[.)]\s|\||>|```|~~~|<|:::|!\[|\[\^|\{)/u.test(line);
}

/** The text of a line of Markdown, as a reader sees it: no links, images, code marks, emphasis or tags. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/gu, "$1")
    .replace(/<[^>]+>/gu, "")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/(\*\*|__)(.+?)\1/gu, "$2")
    .replace(/(^|[^\p{L}\p{N}*])\*(?!\s)(.+?)\*(?![\p{L}\p{N}])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}_])_(?!\s)(.+?)_(?![\p{L}\p{N}])/gu, "$1$2")
    .replace(/\\(.)/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/** The first paragraph of prose of a Markdown file, as plain text; empty when it has none. */
export function firstParagraph(markdown: string): string {
  const lines = withoutFrontmatter(markdown)
    .replace(/<!--[\s\S]*?-->/gu, "")
    .split(/\r?\n/u);
  let fence: string | undefined;
  let paragraph: string[] = [];
  for (const line of lines) {
    const opening = /^\s*(```|~~~)/u.exec(line)?.[1];
    if (fence !== undefined) {
      fence = opening === fence ? undefined : fence;
      continue;
    }
    if (opening !== undefined) {
      fence = opening;
      continue;
    }
    if (line.trim() === "") {
      if (paragraph.length > 0) {
        break;
      }
      continue;
    }
    if (paragraph.length > 0 || isProse(line)) {
      paragraph.push(line);
    } else {
      paragraph = [];
    }
  }
  return plainText(paragraph.join(" "));
}

/**
 * A text cut to a description: whole if short enough, else up to the end of its last sentence that fits, else up to
 * the last word that fits, with an ellipsis.
 */
export function shorten(text: string, length = DESCRIPTION_LENGTH): string {
  if (text.length <= length) {
    return text;
  }
  const head = text.slice(0, length + 1);
  const sentences = [...head.matchAll(/[.!?](?=\s)/gu)].map((match) => match.index + 1);
  const end = sentences.at(-1);
  if (end !== undefined && end >= length / 3) {
    return text.slice(0, end);
  }
  const space = text.slice(0, length).lastIndexOf(" ");
  return `${text.slice(0, space > 0 ? space : length - 1).replace(/[\s,;:.]+$/u, "")}\u2026`;
}

/** The description of a page that gives none: its first paragraph of prose, shortened. */
export function derivedDescription(markdown: string): string {
  return shorten(firstParagraph(markdown));
}

/** The hero of a language's home page, the texts of its share image. */
export interface Hero {
  text: string;
  tagline: string;
}

/** The home page of a language, from its root. */
export function homeFileOf(code: LanguageCode): string {
  return code === "en" ? "apps/site/src/index.md" : `apps/site/src/${code}/index.md`;
}

/** Reads the hero's text and tagline of a language's home page; throws if either is missing. */
export function heroOf(code: LanguageCode): Hero {
  const hero = frontmatterOf(readFileSync(join(REPOSITORY_ROOT, homeFileOf(code)), "utf8")).hero;
  const { text, tagline } = (typeof hero === "object" && hero !== null ? hero : {}) as Record<string, unknown>;
  if (typeof text !== "string" || typeof tagline !== "string") {
    throw new Error(`${homeFileOf(code)}: its hero lacks a text or a tagline, the texts of the share image.`);
  }
  return { text: text.trim(), tagline: tagline.trim() };
}

/** The address of the share image of a language. */
export function shareImageOf(code: LanguageCode): string {
  return `${SITE_URL}/share/${code}.png`;
}

/** robots.txt: every page may be read, and the sitemap lists them. */
export function robotsTxt(): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
}

/**
 * A guide of docs/guides as the site serves it in Markdown, at /guides/<name>.md: the links between guides stay
 * relative, and those that leave docs/guides lead to the repository, as on the guide's page (markdown.ts). Fenced code
 * and inline code are left as they are.
 */
export function guideAsServed(markdown: string, name: string): string {
  const relativePath = `guides/${name}.md`;
  const rewrite = (href: string): string => rewriteLink(href, relativePath) ?? href;
  let fence: string | undefined;
  return markdown
    .split("\n")
    .map((line) => {
      const opening = /^\s*(```|~~~)/u.exec(line)?.[1];
      if (fence !== undefined || opening !== undefined) {
        fence = fence === undefined ? opening : opening === fence ? undefined : fence;
        return line;
      }
      const definition = /^(\s{0,3}\[[^\]]+\]:\s*)(\S+)(.*)$/u.exec(line);
      if (definition !== null) {
        return `${definition[1] ?? ""}${rewrite(definition[2] ?? "")}${definition[3] ?? ""}`;
      }
      return line
        .split(/(`[^`]*`)/u)
        .map((part) =>
          part.startsWith("`")
            ? part
            : part.replace(/\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/gu, (_whole, href: string, title: string) => {
                return `](${rewrite(href)}${title})`;
              }),
        )
        .join("");
    })
    .join("\n");
}

/** A link of llms.txt: its title, its address, and what it holds. */
export interface LlmsLink {
  title: string;
  url: string;
  description: string;
}

/** llms.txt, in the format of llmstxt.org: the name, a summary, a paragraph, then sections of links. */
export function llmsTxt(summary: string, paragraph: string, sections: Record<string, LlmsLink[]>): string {
  const lines = ["# Pitrus", "", `> ${summary}`, "", paragraph, ""];
  for (const [heading, links] of Object.entries(sections)) {
    lines.push(`## ${heading}`, "");
    for (const link of links) {
      lines.push(`- [${link.title}](${link.url})${link.description === "" ? "" : `: ${link.description}`}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
