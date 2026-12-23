// The rules of the translations of the site (docs/adr/0051), which `pnpm check` runs through scripts/translations.ts:
// - English is the reference. Each page, each guide of docs/guides and the texts of .vitepress/i18n have a
//   translation in each published language, which records the hash of its English source: when the source changes,
//   the translation is behind until someone translates the change and marks it.
// - A translation keeps what must never be translated as its source has it: the code blocks, the inline code
//   (commands, variables, file names), the targets of the links and images, the HTML and the components, and the
//   anchors of the headings, which it gives explicitly ({#anchor}) so that every link to a heading holds in every
//   language, and the marker of each callout (> [!WARNING]), in the same order: the site titles each callout in the
//   page's language from its marker.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { parse as parseYaml } from "yaml";

import { CALLOUT_MARKER, slugify } from "../.vitepress/markdown.ts";
import { GUIDES, LANGUAGES } from "../.vitepress/site.ts";

/** A file to translate, and its translation in one language: paths from the root of the repository. */
export interface Translatable {
  readonly source: string;
  readonly translation: string;
  readonly kind: "markdown" | "texts";
}

/** The site's package, from the root of the repository. */
export const SITE = "apps/site";

const LANGUAGE_CODES = new Set<string>(LANGUAGES.map((language) => language.code));

/** The frontmatter keys whose values are not text: a translation keeps them as its source has them. */
const KEPT_KEYS = new Set(["layout", "link", "src", "theme"]);

/** The key of the frontmatter, or the words of the comment, that record the hash of the source. */
const HASH_KEY = "sourceHash";
const TEXTS_HASH = /^\/\/ Translated from en\.ts, source hash ([0-9a-f]{16})\.$/mu;

/** The hash a translation records of its source: the start of the SHA-256 of its bytes. */
export function sourceHash(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** The English pages of the site: its Markdown files outside the language folders, but the templates of routes. */
function englishPages(root: string): string[] {
  const pages: string[] = [];
  const walk = (folder: string): void => {
    for (const name of readdirSync(join(root, folder)).sort()) {
      const path = `${folder}/${name}`;
      if (statSync(join(root, path)).isDirectory()) {
        if (!(folder === `${SITE}/src` && (LANGUAGE_CODES.has(name) || name === "public"))) {
          walk(path);
        }
      } else if (name.endsWith(".md") && !name.includes("[")) {
        pages.push(path);
      }
    }
  };
  walk(`${SITE}/src`);
  return pages;
}

/** Every file to translate into a language, with the path of its translation. */
export function translatables(root: string, code: string): Translatable[] {
  return [
    ...englishPages(root).map((source) => ({
      source,
      translation: source.replace(`${SITE}/src/`, `${SITE}/src/${code}/`),
      kind: "markdown" as const,
    })),
    ...GUIDES.map((guide) => ({
      source: `docs/guides/${guide}.md`,
      translation: `${SITE}/src/${code}/guides/${guide}.md`,
      kind: "markdown" as const,
    })),
    {
      source: `${SITE}/.vitepress/i18n/en.ts`,
      translation: `${SITE}/.vitepress/i18n/${code}.ts`,
      kind: "texts" as const,
    },
  ];
}

/** Splits a Markdown file into its frontmatter (parsed) and its body. */
function splitFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(content);
  if (match === null) {
    return { frontmatter: {}, body: content };
  }
  const parsed: unknown = parseYaml(match[1] ?? "");
  return {
    frontmatter: typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {},
    body: content.slice(match[0].length),
  };
}

/** The hash a translation records, if any. */
export function declaredHash(content: string, kind: Translatable["kind"]): string | undefined {
  if (kind === "texts") {
    return TEXTS_HASH.exec(content)?.[1];
  }
  const value = splitFrontmatter(content).frontmatter[HASH_KEY];
  return typeof value === "string" ? value : undefined;
}

/** The translation with the hash of its source recorded, in place of the one it had. */
export function withHash(content: string, kind: Translatable["kind"], hash: string): string {
  if (kind === "texts") {
    const line = `// Translated from en.ts, source hash ${hash}.`;
    return TEXTS_HASH.test(content) ? content.replace(TEXTS_HASH, line) : `${line}\n${content}`;
  }
  const line = `${HASH_KEY}: ${hash}`;
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(content);
  if (match === null) {
    return `---\n${line}\n---\n\n${content}`;
  }
  const lines = (match[1] ?? "").split("\n").filter((entry) => !entry.startsWith(`${HASH_KEY}:`));
  return `---\n${[line, ...lines].join("\n")}\n---\n${content.slice(match[0].length)}`;
}

/** What a translation keeps of its source, as read from its Markdown. */
export interface Structure {
  /** Each heading, in order: its level and its anchor. */
  readonly headings: string[];
  /** Headings of a translation that give no explicit anchor. */
  readonly unanchored: string[];
  readonly codeBlocks: string[];
  readonly inlineCode: string[];
  readonly targets: string[];
  readonly html: string[];
  /** The marker of each callout (GitHub's alerts), as written, in order: "[!WARNING]". */
  readonly callouts: string[];
}

const markdown = new MarkdownIt({ html: true });

/** The text of a heading as the anchor plugin reads it: its text and its inline code. */
function headingText(inline: Token | undefined): string {
  return (inline?.children ?? [])
    .filter((child) => child.type === "text" || child.type === "code_inline")
    .map((child) => child.content)
    .join("");
}

/** Reads the structure of a Markdown body. A translation must give every heading its anchor. */
export function structureOf(body: string, translation: boolean): Structure {
  const tokens = markdown.parse(body, {});
  const headings: string[] = [];
  const unanchored: string[] = [];
  const codeBlocks: string[] = [];
  const inlineCode: string[] = [];
  const targets: string[] = [];
  const html: string[] = [];
  const callouts: string[] = [];
  const seen = new Map<string, number>();
  tokens.forEach((token, index) => {
    // A callout: a quote whose first paragraph starts with its marker.
    const first = tokens[index + 2];
    if (token.type === "blockquote_open" && tokens[index + 1]?.type === "paragraph_open" && first?.type === "inline") {
      const marker = CALLOUT_MARKER.exec(first.content);
      if (marker !== null) {
        callouts.push(`[!${marker[1] ?? ""}]`);
      }
    }
    if (token.type === "heading_open") {
      const text = headingText(tokens[index + 1]);
      const explicit = /\s*\{#([^}\s]+)\}\s*$/u.exec(text);
      let anchor = explicit?.[1];
      if (anchor === undefined) {
        if (translation) {
          unanchored.push(text.trim());
        }
        const base = slugify(text);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        anchor = count === 0 ? base : `${base}-${String(count)}`;
      }
      headings.push(`${token.tag} #${anchor}`);
    } else if (token.type === "fence" || token.type === "code_block") {
      codeBlocks.push(`${token.info}\n${token.content}`);
    } else if (token.type === "html_block") {
      html.push(token.content.trim());
    }
    for (const child of token.children ?? []) {
      if (child.type === "code_inline") {
        inlineCode.push(child.content);
      } else if (child.type === "link_open") {
        targets.push(child.attrGet("href") ?? "");
      } else if (child.type === "image") {
        targets.push(child.attrGet("src") ?? "");
      } else if (child.type === "html_inline") {
        html.push(child.content.trim());
      }
    }
  });
  return { headings, unanchored, codeBlocks, inlineCode, targets, html, callouts };
}

/** What differs between two lists that should hold the same items, whatever their order. */
function multisetDifferences(what: string, source: string[], translation: string[]): string[] {
  const counts = new Map<string, number>();
  for (const item of source) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  for (const item of translation) {
    counts.set(item, (counts.get(item) ?? 0) - 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count !== 0)
    .map(([item, count]) =>
      count > 0
        ? `${what} ${JSON.stringify(item)} is missing ${String(count)} time(s)`
        : `${what} ${JSON.stringify(item)} is not in the source (${String(-count)} time(s) more)`,
    );
}

/** What differs between the frontmatter of a source and of its translation, beyond the texts. */
function frontmatterDifferences(source: unknown, translation: unknown, path = ""): string[] {
  if (Array.isArray(source)) {
    if (!Array.isArray(translation) || translation.length !== source.length) {
      return [`frontmatter ${path}: not the same list as the source`];
    }
    return source.flatMap((item, index) =>
      frontmatterDifferences(item, translation[index], `${path}[${String(index)}]`),
    );
  }
  if (typeof source === "object" && source !== null) {
    if (typeof translation !== "object" || translation === null) {
      return [`frontmatter ${path}: not the same structure as the source`];
    }
    const own = translation as Record<string, unknown>;
    const keys = new Set([...Object.keys(source), ...Object.keys(own).filter((key) => key !== HASH_KEY)]);
    return [...keys].flatMap((key) => {
      const at = path === "" ? key : `${path}.${key}`;
      if (!(key in source) || !(key in own)) {
        return [`frontmatter ${at}: present on one side only`];
      }
      const value = (source as Record<string, unknown>)[key];
      if (KEPT_KEYS.has(key) && value !== own[key]) {
        return [`frontmatter ${at}: must stay ${JSON.stringify(value)}`];
      }
      return frontmatterDifferences(value, own[key], at);
    });
  }
  return [];
}

/** What a Markdown translation changed of what it must keep from its source. */
export function markdownDifferences(source: string, translation: string): string[] {
  const from = splitFrontmatter(source);
  const to = splitFrontmatter(translation);
  const expected = structureOf(from.body, false);
  const found = structureOf(to.body, true);
  const problems = frontmatterDifferences(from.frontmatter, to.frontmatter);
  problems.push(...found.unanchored.map((heading) => `heading "${heading}" gives no anchor: add {#…} as the source's`));
  if (expected.headings.join("\n") !== found.headings.join("\n")) {
    problems.push(
      `headings differ from the source: expected ${expected.headings.join(", ")}; found ${found.headings.join(", ")}`,
    );
  }
  if (expected.callouts.join(", ") !== found.callouts.join(", ")) {
    problems.push(
      `callouts differ from the source: expected ${expected.callouts.join(", ") || "none"}; found ` +
        `${found.callouts.join(", ") || "none"}: each marker stays as it is, in the same order`,
    );
  }
  if (expected.codeBlocks.join("\0") !== found.codeBlocks.join("\0")) {
    problems.push("code blocks differ from the source: they are kept as they are, in the same order");
  }
  problems.push(
    ...multisetDifferences("inline code", expected.inlineCode, found.inlineCode),
    ...multisetDifferences("link or image target", expected.targets, found.targets),
    ...multisetDifferences("HTML or component", expected.html, found.html),
  );
  return problems;
}

/** The English sources' translations that are missing, behind or wrong in one language. */
export function languageProblems(root: string, code: string, required: boolean): string[] {
  const problems: string[] = [];
  const expected = translatables(root, code);
  for (const { source, translation, kind } of expected) {
    const path = join(root, translation);
    if (!existsSync(path)) {
      if (required) {
        problems.push(`${translation}: missing, the translation of ${source}`);
      }
      continue;
    }
    const sourceContent = readFileSync(join(root, source), "utf8");
    const content = readFileSync(path, "utf8");
    const declared = declaredHash(content, kind);
    if (declared !== sourceHash(sourceContent)) {
      problems.push(
        declared === undefined
          ? `${translation}: records no hash of its source ${source}`
          : `${translation}: behind its source ${source}, which changed since; translate the change, then mark it`,
      );
    }
    if (kind === "markdown") {
      problems.push(...markdownDifferences(sourceContent, content).map((problem) => `${translation}: ${problem}`));
    }
  }
  const known = new Set(expected.map((entry) => entry.translation));
  const folder = join(root, SITE, "src", code);
  if (existsSync(folder)) {
    const walk = (directory: string): void => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) {
          walk(path);
        } else if (!known.has(relative(root, path))) {
          problems.push(`${relative(root, path)}: has no English source`);
        }
      }
    };
    walk(folder);
  }
  return problems;
}
