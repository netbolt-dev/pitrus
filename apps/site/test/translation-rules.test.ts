import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { GUIDES } from "../.vitepress/site.ts";
import {
  declaredHash,
  languageProblems,
  markdownDifferences,
  sourceHash,
  structureOf,
  withHash,
} from "../scripts/translation-rules.ts";

const SOURCE = `# Install Pitrus

Set \`PITRUS_ORIGIN\` to the address, as [the guide](protect.md) says.

## 5. Enter the storage

\`\`\`sh
pnpm check
\`\`\`

<InterfaceScreen name="restore" />
`;

const TRANSLATION = `# Installer Pitrus {#install-pitrus}

Donnez à \`PITRUS_ORIGIN\` l'adresse, comme le dit [le guide](protect.md).

## 5. Saisir le stockage {#5-enter-the-storage}

\`\`\`sh
pnpm check
\`\`\`

<InterfaceScreen name="restore" />
`;

describe("the structure a translation keeps", () => {
  it("accepts a translation that keeps the code, the targets, the components and the anchors", () => {
    expect(markdownDifferences(SOURCE, TRANSLATION)).toEqual([]);
  });

  it("refuses a translated command", () => {
    const changed = TRANSLATION.replace("pnpm check\n", "pnpm vérifier\n");
    expect(markdownDifferences(SOURCE, changed)).toContain(
      "code blocks differ from the source: they are kept as they are, in the same order",
    );
  });

  it("refuses a variable renamed in inline code", () => {
    const changed = TRANSLATION.replace("`PITRUS_ORIGIN`", "`PITRUS_ORIGINE`");
    expect(markdownDifferences(SOURCE, changed)).toEqual([
      'inline code "PITRUS_ORIGIN" is missing 1 time(s)',
      'inline code "PITRUS_ORIGINE" is not in the source (1 time(s) more)',
    ]);
  });

  it("refuses a link that leads elsewhere", () => {
    const changed = TRANSLATION.replace("(protect.md)", "(restore.md)");
    expect(markdownDifferences(SOURCE, changed)).toHaveLength(2);
  });

  it("refuses a heading without its anchor, or with another one", () => {
    expect(markdownDifferences(SOURCE, TRANSLATION.replace(" {#install-pitrus}", ""))[0]).toBe(
      'heading "Installer Pitrus" gives no anchor: add {#…} as the source\'s',
    );
    expect(markdownDifferences(SOURCE, TRANSLATION.replace("{#5-enter-the-storage}", "{#5-saisir}"))).toEqual([
      expect.stringMatching(/^headings differ from the source/u),
    ]);
  });

  it("refuses a component changed or left out", () => {
    expect(markdownDifferences(SOURCE, TRANSLATION.replace('name="restore"', 'name="overview"'))).toHaveLength(2);
  });

  it("names the anchors of the source as GitHub does, numbered when they repeat", () => {
    expect(structureOf("# A\n\n## 1. Check\n\n## 1. Check\n\n## Pitrus's `pitrus` member\n", false).headings).toEqual([
      "h1 #a",
      "h2 #1-check",
      "h2 #1-check-1",
      "h2 #pitruss-pitrus-member",
    ]);
  });

  it("refuses a callout whose marker is translated, changed, left out or moved", () => {
    const source = "# A\n\n> [!WARNING]\n> Keep the file.\n\n> [!NOTE]\n> It is optional.\n\n> A quote.\n";
    const translated =
      "# A {#a}\n\n> [!WARNING]\n> Gardez le fichier.\n\n> [!NOTE]\n> Elle est facultative.\n\n> Une citation.\n";
    expect(structureOf(source, false).callouts).toEqual(["[!WARNING]", "[!NOTE]"]);
    expect(markdownDifferences(source, translated)).toEqual([]);
    const problem = (found: string): string =>
      `callouts differ from the source: expected [!WARNING], [!NOTE]; found ${found}: each marker stays as it is, in the same order`;
    expect(markdownDifferences(source, translated.replace("[!WARNING]", "[!ATTENTION]"))).toEqual([
      problem("[!ATTENTION], [!NOTE]"),
    ]);
    expect(markdownDifferences(source, translated.replace("[!WARNING]", "[!Warning]"))).toEqual([
      problem("[!Warning], [!NOTE]"),
    ]);
    expect(markdownDifferences(source, translated.replace("> [!NOTE]\n", ""))).toEqual([problem("[!WARNING]")]);
    const swapped = "# A {#a}\n\n> [!NOTE]\n> Elle est facultative.\n\n> [!WARNING]\n> Gardez le fichier.\n";
    expect(markdownDifferences(source, swapped)).toEqual([problem("[!NOTE], [!WARNING]")]);
    expect(markdownDifferences("# A\n", "# A {#a}\n\n> [!TIP]\n> Un conseil.\n")).toEqual([
      "callouts differ from the source: expected none; found [!TIP]: each marker stays as it is, in the same order",
    ]);
  });

  it("keeps the frontmatter's links and layout, and lets its texts be translated", () => {
    const source =
      "---\nlayout: home\nhero:\n  text: Restore\n  actions:\n    - text: Install\n      link: /guides/install\n---\n";
    const translated = source.replace("text: Restore", "text: Restaurer").replace("text: Install", "text: Installer");
    expect(markdownDifferences(source, withHash(translated, "markdown", "0123456789abcdef"))).toEqual([]);
    expect(markdownDifferences(source, translated.replace("/guides/install", "/fr/guides/install"))).toEqual([
      'frontmatter hero.actions[0].link: must stay "/guides/install"',
    ]);
  });
});

describe("the hash of the source", () => {
  it("is recorded in the frontmatter of a page, and read back", () => {
    const marked = withHash(TRANSLATION, "markdown", sourceHash(SOURCE));
    expect(marked.startsWith(`---\nsourceHash: ${sourceHash(SOURCE)}\n---\n\n# Installer`)).toBe(true);
    expect(declaredHash(marked, "markdown")).toBe(sourceHash(SOURCE));
    const again = withHash(marked, "markdown", "fedcba9876543210");
    expect(declaredHash(again, "markdown")).toBe("fedcba9876543210");
    expect(again.match(/sourceHash/gu)).toHaveLength(1);
  });

  it("is recorded in a comment of the texts, and read back", () => {
    const marked = withHash('export const fr = { a: "b" };\n', "texts", "0123456789abcdef");
    expect(marked).toBe('// Translated from en.ts, source hash 0123456789abcdef.\nexport const fr = { a: "b" };\n');
    expect(declaredHash(withHash(marked, "texts", "fedcba9876543210"), "texts")).toBe("fedcba9876543210");
  });
});

describe("the translations of a language", () => {
  let root: string;

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function write(path: string, content: string): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  /** A repository with one page, the guides and the texts in English, and French that translates them all. */
  function repository(): void {
    root = mkdtempSync(join(tmpdir(), "pitrus-site-"));
    write("apps/site/src/index.md", SOURCE);
    write("apps/site/src/guides/[guide].md", "<!-- @content -->\n");
    write("apps/site/src/public/screens/x.md", "not a page\n");
    write("apps/site/.vitepress/i18n/en.ts", "export const en = {};\n");
    write(
      "apps/site/.vitepress/i18n/fr.ts",
      withHash("export const fr = {};\n", "texts", sourceHash("export const en = {};\n")),
    );
    write("apps/site/src/fr/index.md", withHash(TRANSLATION, "markdown", sourceHash(SOURCE)));
    for (const guide of GUIDES) {
      write(`docs/guides/${guide}.md`, `# ${guide}\n`);
      write(
        `apps/site/src/fr/guides/${guide}.md`,
        withHash(`# ${guide} {#${guide}}\n`, "markdown", sourceHash(`# ${guide}\n`)),
      );
    }
  }

  it("finds nothing to say of a complete and current language", () => {
    repository();
    expect(languageProblems(root, "fr", true)).toEqual([]);
  });

  it("names a translation whose source changed since", () => {
    repository();
    write("docs/guides/restore.md", "# restore\n\nA new sentence.\n");
    expect(languageProblems(root, "fr", true)).toEqual([
      "apps/site/src/fr/guides/restore.md: behind its source docs/guides/restore.md, which changed since; translate the change, then mark it",
    ]);
  });

  it("names a missing translation in a published language only", () => {
    repository();
    rmSync(join(root, "apps/site/src/fr/guides/protect.md"));
    expect(languageProblems(root, "fr", true)).toEqual([
      "apps/site/src/fr/guides/protect.md: missing, the translation of docs/guides/protect.md",
    ]);
    expect(languageProblems(root, "fr", false)).toEqual([]);
  });

  it("names a translated file that has no English source", () => {
    repository();
    write("apps/site/src/fr/old.md", "# Old {#old}\n");
    expect(languageProblems(root, "fr", true)).toEqual(["apps/site/src/fr/old.md: has no English source"]);
  });
});
