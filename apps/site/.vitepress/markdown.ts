// How the site reads its Markdown: the anchors of the headings as GitHub makes them, so that the links the guides
// carry work on the site as they do in the repository, the links that leave the site (to the code, the
// architecture, the ADRs, SECURITY.md) rewritten to the repository on GitHub, and the callouts of the guides (GitHub's
// alerts) titled in the language of their page.
import { existsSync, statSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

import type { MarkdownRenderer } from "vitepress";

import { format, textsOf } from "./i18n/index.ts";
import type { SiteTexts } from "./i18n/texts.ts";
import { LANGUAGES, REPOSITORY_BRANCH, REPOSITORY_URL } from "./site.ts";

/** The root of the repository. */
export const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * The anchor of a heading as GitHub makes it: lower case, without punctuation, spaces turned into hyphens. VitePress
 * would prefix with "_" an anchor that starts with a digit, and the guides link to "#5-enter-the-storage-…".
 */
export function slugify(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

const LOCALE_PREFIX = new RegExp(`^(?:(?:${LANGUAGES.map((language) => language.code).join("|")})/)?`, "u");

/**
 * The folder of the repository whose relative links a page carries: docs/guides for a guide, in any language, since
 * its translations keep the links of the English guide as they are. Undefined for the other pages of the site, which
 * link to the repository with the scheme "repo:".
 */
export function linkBase(relativePath: string): string | undefined {
  return relativePath.replace(LOCALE_PREFIX, "").startsWith("guides/") ? "docs/guides" : undefined;
}

/**
 * The address on GitHub of a path of the repository: a file under /blob/, a folder under /tree/. Throws if the path
 * does not exist: a dead link fails the build, as VitePress does for the links inside the site.
 */
export function repositoryLink(path: string, hash = ""): string {
  const normalized = posix.normalize(path).replace(/\/$/u, "");
  if (normalized.startsWith("..") || !existsSync(`${REPOSITORY_ROOT}${normalized}`)) {
    throw new Error(`Dead link to the repository: ${path}`);
  }
  const kind = statSync(`${REPOSITORY_ROOT}${normalized}`).isDirectory() ? "tree" : "blob";
  return `${REPOSITORY_URL}/${kind}/${REPOSITORY_BRANCH}/${normalized}${hash}`;
}

/** The pages of the repository on GitHub that are not files, which a page reaches by the scheme "github:". */
export const GITHUB_PAGES: readonly string[] = ["discussions", "issues", "issues/new", "releases"];

/** The address of a page of the repository on GitHub that is not a file. Throws for another, as for a dead link. */
export function githubPageLink(page: string, hash = ""): string {
  if (!GITHUB_PAGES.includes(page)) {
    throw new Error(`Unknown page of the repository on GitHub: ${page}`);
  }
  return `${REPOSITORY_URL}/${page}${hash}`;
}

/**
 * Where a link of a page leads, if it leaves the site for the repository; undefined if the site resolves it itself
 * (an anchor, an absolute path, another guide, an address with a scheme).
 */
export function rewriteLink(href: string, relativePath: string): string | undefined {
  const [path = "", hash = ""] = href.split(/(?=#)/u);
  if (path.startsWith("repo:")) {
    return repositoryLink(path.slice("repo:".length), hash);
  }
  if (path.startsWith("github:")) {
    return githubPageLink(path.slice("github:".length), hash);
  }
  const base = linkBase(relativePath);
  if (base === undefined || path === "" || path.startsWith("/") || /^[a-z][a-z0-9+.-]*:/iu.test(path)) {
    return undefined;
  }
  const target = posix.normalize(posix.join(base, path));
  return target.startsWith(`${base}/`) ? undefined : repositoryLink(target, hash);
}

/** The language of a page by its path from the source folder: its folder, or undefined for an English page. */
export function languageOfPage(relativePath: string): string | undefined {
  const folder = relativePath.split("/")[0] ?? "";
  return LANGUAGES.some((language) => language.code === folder && language.code !== "en") ? folder : undefined;
}

/**
 * A path of the site in the language of the page: a translation keeps the links of its English source as they are,
 * "/guides/install", and leads to the page of its own language, "/fr/guides/install". Undefined for what is not a
 * path of the site, or a page in English.
 */
export function localLink(href: string, relativePath: string): string | undefined {
  const language = languageOfPage(relativePath);
  if (language === undefined || !href.startsWith("/") || href.startsWith("//")) {
    return undefined;
  }
  return `/${language}${href}`;
}

/** Rewrites the links of every page through rewriteLink, then localLink. */
export function repositoryLinks(md: MarkdownRenderer): void {
  md.core.ruler.after("inline", "pitrus-repository-links", (state) => {
    const env = state.env as { relativePath?: string };
    const relativePath = env.relativePath ?? "";
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        const href = token.type === "link_open" ? token.attrGet("href") : null;
        const rewritten =
          href === null ? undefined : (rewriteLink(href, relativePath) ?? localLink(href, relativePath));
        if (rewritten !== undefined) {
          token.attrSet("href", rewritten);
        }
      }
    }
  });
}

/** The kinds of GitHub's alerts, by the word of their marker in lower case: > [!NOTE] and the four others. */
export const CALLOUTS = [
  "note",
  "tip",
  "important",
  "warning",
  "caution",
] as const satisfies readonly (keyof SiteTexts["callouts"])[];

/** The marker of an alert at the start of its quote, and what follows it on its line: VitePress's own reading. */
export const CALLOUT_MARKER = /^\[!([\w-]+)\]([^\n\r]*)/u;

/** The title of a callout in the language of its page, or undefined for a marker that is not one of GitHub's alerts. */
export function calloutTitle(marker: string, relativePath: string): string | undefined {
  const kind = CALLOUTS.find((callout) => callout === marker.toLowerCase());
  return kind === undefined ? undefined : textsOf(languageOfPage(relativePath) ?? "en").callouts[kind];
}

/**
 * Titles each callout in the language of its page. VitePress renders GitHub's alerts (its rule "github-alerts") with
 * the title written after the marker, or with one title for the whole site; this rule, run just before it, writes
 * after a marker that has none the title of the page's language, which VitePress then takes as written. A title the
 * page gives itself is left as it is. The English guides come through the route guides/[guide].md, at "guides/…".
 */
export function calloutTitles(md: MarkdownRenderer): void {
  md.core.ruler.before("github-alerts", "pitrus-callout-titles", (state) => {
    const env = state.env as { relativePath?: string };
    const relativePath = env.relativePath ?? "";
    const tokens = state.tokens;
    tokens.forEach((open, index) => {
      if (open.type !== "blockquote_open") {
        return;
      }
      // The first line of the quote, where VitePress reads the marker: its first inline content before it closes.
      const end = tokens.findIndex(
        (token, at) => at > index && token.type === "blockquote_close" && token.level === open.level,
      );
      const inline = tokens.slice(index + 1, end < 0 ? undefined : end).find((token) => token.type === "inline");
      const match = inline === undefined ? null : CALLOUT_MARKER.exec(inline.content);
      if (inline === undefined || match === null || (match[2] ?? "").trim() !== "") {
        return;
      }
      const title = calloutTitle(match[1] ?? "", relativePath);
      if (title !== undefined) {
        inline.content = `[!${match[1] ?? ""}] ${title}${inline.content.slice(match[0].length)}`;
      }
    });
  });
}

/** What the link of a heading to itself reads and writes of markdown-it's state: its tokens, and how to make one. */
interface PermalinkToken {
  type: string;
  content: string;
  children: PermalinkToken[] | null;
  attrs: [string, string][] | null;
  meta: unknown;
}

interface PermalinkState {
  env: unknown;
  tokens: PermalinkToken[];
  Token: new (type: string, tag: string, nesting: -1 | 0 | 1) => PermalinkToken;
}

/**
 * The link of a heading to itself, as VitePress draws it, but named in the language of its page: VitePress names it
 * in English on every page ("Permalink to ..."). Its name is the heading's text, its code included.
 */
export function permalink(slug: string, _options: unknown, state: PermalinkState, index: number): void {
  const env = state.env as { relativePath?: string };
  const inline = state.tokens[index + 1];
  const title = (inline?.children ?? [])
    .filter((token) => token.type === "text" || token.type === "code_inline")
    .reduce((text, token) => text + token.content, "")
    .trim();
  const label = format(textsOf(languageOfPage(env.relativePath ?? "") ?? "en").theme.permalink, { title });
  const space = new state.Token("text", "", 0);
  space.content = " ";
  const open = new state.Token("link_open", "a", 1);
  open.attrs = [
    ["class", "header-anchor"],
    ["href", `#${slug}`],
    ["aria-label", label],
  ];
  const symbol = new state.Token("html_inline", "", 0);
  symbol.content = "&#8203;";
  symbol.meta = { isPermalinkSymbol: true };
  inline?.children?.push(space, open, symbol, new state.Token("link_close", "a", -1));
}
