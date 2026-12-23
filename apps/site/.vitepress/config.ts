// The configuration of the site (docs/adr/0051): VitePress, its pages in src/, the guides read from docs/guides, the
// theme of the interface, a language per folder. Nothing on the site calls another host: no font service, no
// analytics, no cookie, a search index built with the site.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type DefaultTheme, defineConfig, type HeadConfig, type LocaleConfig, type PageData } from "vitepress";

import { TEXTS } from "./i18n/index.ts";
import type { SiteTexts } from "./i18n/texts.ts";
import { calloutTitles, permalink, REPOSITORY_ROOT, repositoryLinks, slugify } from "./markdown.ts";
import {
  derivedDescription,
  editUrlOf,
  frontmatterOf,
  GUIDES_FOLDER,
  guideAsServed,
  type Hero,
  heroOf,
  lastChangeOf,
  llmsTxt,
  OG_LOCALES,
  robotsTxt,
  searchedMarkdownOf,
  shareImageOf,
  sourceFileOf,
  SOURCE_FOLDER,
} from "./metadata.ts";
import { GUIDES, LANGUAGES, type LanguageCode, PUBLISHED_LANGUAGES, REPOSITORY_URL, SITE_URL } from "./site.ts";
import { INTERFACE_STYLESHEET, interfaceTokens, pageBackgrounds } from "./tokens.ts";

/**
 * The logos of Pitrus the site serves, each at its file's name from docs/logo, their one copy: the slice alone, the
 * favicon; the horizontal logo, the header's (ADR 0052).
 */
const LOGOS = ["pitrus.svg", "pitrus-horizontal.svg"].map((name) => ({
  name,
  path: fileURLToPath(new URL(`../../../docs/logo/${name}`, import.meta.url)),
}));

/** The background of the page in each theme, from the stylesheet of the interface. */
const BACKGROUNDS = pageBackgrounds(readFileSync(INTERFACE_STYLESHEET, "utf8"));

/** The path of a language's pages: "/" for English, "/fr/" for French. */
function prefixOf(code: string): string {
  return code === "en" ? "/" : `/${code}/`;
}

function themeOf(code: string, t: SiteTexts): DefaultTheme.Config {
  const at = prefixOf(code);
  const sidebar: DefaultTheme.SidebarItem[] = [
    {
      text: t.nav.docs,
      items: [{ text: t.sidebar.overview, link: `${at}guides/` }],
    },
    {
      text: t.sidebar.guides,
      items: GUIDES.map((guide) => ({ text: t.guides[guide], link: `${at}guides/${guide}` })),
    },
    {
      text: t.sidebar.about,
      items: [
        { text: t.sidebar.releases, link: `${at}releases` },
        { text: t.sidebar.legal, link: `${at}legal` },
      ],
    },
  ];
  return {
    nav: [
      { text: t.nav.howItWorks, link: `${at}how-it-works` },
      { text: t.nav.security, link: `${at}security` },
      { text: t.nav.docs, link: `${at}guides/`, activeMatch: `^${at}guides/` },
      { text: t.nav.comparison, link: `${at}comparison` },
      { text: t.nav.support, link: `${at}support` },
    ],
    // The pages the sidebar lists show it too: from a guide, a click on them keeps it in its place.
    sidebar: { [`${at}guides/`]: sidebar, [`${at}releases`]: sidebar, [`${at}legal`]: sidebar },
    outline: { level: [2, 3], label: t.theme.outline },
    // The date each page last changed, from git (transformPageData), written in the page's language.
    lastUpdated: { text: t.theme.lastUpdated, formatOptions: { dateStyle: "long", forceLocale: true } },
    // The address of each page's source is computed with its data (transformPageData): VitePress sends this function
    // to the browser as its text, without what it closes over, so it only reads the page.
    editLink: { pattern: (page) => (page as PageData & { editUrl?: string }).editUrl ?? "", text: t.theme.editLink },
    docFooter: { prev: t.theme.previous, next: t.theme.next },
    darkModeSwitchLabel: t.theme.appearance,
    lightModeSwitchTitle: t.theme.switchToLight,
    darkModeSwitchTitle: t.theme.switchToDark,
    sidebarMenuLabel: t.theme.menu,
    returnToTopLabel: t.theme.returnToTop,
    langMenuLabel: t.theme.changeLanguage,
    navMenuLabel: t.theme.mainNavigation,
    mobileMenuLabel: t.theme.menu,
    extraMenuLabel: t.theme.moreOptions,
    skipToContentLabel: t.theme.skipToContent,
    notFound: {
      title: t.theme.notFoundTitle,
      quote: t.theme.notFoundQuote,
      link: at,
      linkLabel: t.theme.notFoundLinkLabel,
      linkText: t.theme.notFoundLinkText,
    },
  };
}

function searchTranslationsOf(t: SiteTexts): NonNullable<DefaultTheme.LocalSearchOptions["translations"]> {
  return {
    button: { buttonText: t.theme.search, buttonAriaLabel: t.theme.searchLabel },
    modal: {
      displayDetails: t.theme.searchDetails,
      resetButtonTitle: t.theme.searchReset,
      backButtonTitle: t.theme.searchBack,
      noResultsText: t.theme.searchNoResults,
      footer: {
        selectText: t.theme.searchSelect,
        selectKeyAriaLabel: t.theme.searchSelectKey,
        navigateText: t.theme.searchNavigate,
        navigateUpKeyAriaLabel: t.theme.searchUpKey,
        navigateDownKeyAriaLabel: t.theme.searchDownKey,
        closeText: t.theme.searchClose,
        closeKeyAriaLabel: t.theme.searchCloseKey,
      },
    },
  };
}

const published = LANGUAGES.filter((language) => PUBLISHED_LANGUAGES.includes(language.code));

/** The address of a page, from its file: index.md is its folder, the others lose ".md" (clean URLs). */
function addressOf(relativePath: string): string {
  return `${SITE_URL}/${relativePath.replace(/(^|\/)index\.md$/u, "$1").replace(/\.md$/u, "")}`;
}

/** The language of a page, from its folder, and its path inside that language. */
function splitPath(relativePath: string): { code: LanguageCode; path: string } {
  const [first = "", ...rest] = relativePath.split("/");
  const language = published.find((candidate) => candidate.code !== "en" && candidate.code === first);
  return language === undefined ? { code: "en", path: relativePath } : { code: language.code, path: rest.join("/") };
}

/** The texts of each language's share image, read once from its home page. */
const heroes = new Map<LanguageCode, Hero>();
function heroFor(code: LanguageCode): Hero {
  const hero = heroes.get(code) ?? heroOf(code);
  heroes.set(code, hero);
  return hero;
}

/** The description of an English page of the site: its own, or one taken from its first paragraph. */
function englishDescription(file: string): string {
  const markdown = readFileSync(file, "utf8");
  const own = frontmatterOf(markdown).description;
  return typeof own === "string" && own.trim() !== "" ? own.trim() : derivedDescription(markdown);
}

/**
 * The guides of docs/guides, in the order of the sidebar, then any other: each served at /guides/<name> and, as
 * Markdown, at /guides/<name>.md.
 */
function guideNames(): string[] {
  const files = readdirSync(GUIDES_FOLDER)
    .filter((name) => name.endsWith(".md"))
    .map((name) => basename(name, ".md"));
  const ordered: string[] = GUIDES.filter((guide) => files.includes(guide));
  return [...ordered, ...files.filter((file) => !ordered.includes(file)).sort()];
}

/** What llms.txt says of Pitrus after its summary. */
const LLMS_PARAGRAPH =
  "Pitrus is an open-source tool, installed from the template catalog of Dokploy, that drives everything through " +
  "the API of Dokploy. An agent on each server follows each protected database like a replica and keeps its changes, " +
  "encrypted with public keys, in an S3-compatible bucket of your own. A restore creates a new database next to the " +
  "original, as it was at the minute you choose. The guides below are its documentation, in Markdown.";

/** The pages of llms.txt besides the guides: how Pitrus works, its security, the comparison and the support. */
const LLMS_PAGES = [
  { page: "how-it-works", title: TEXTS.en.nav.howItWorks },
  { page: "security", title: TEXTS.en.nav.security },
  { page: "comparison", title: TEXTS.en.nav.comparison },
  { page: "support", title: TEXTS.en.nav.support },
] as const;

export default defineConfig({
  srcDir: "src",
  // Beside the other packages' builds, which the repository's ignore files already leave out.
  outDir: "dist",
  cacheDir: "dist-cache",
  title: "Pitrus",
  cleanUrls: true,
  // A link to a page that does not exist fails the build (VitePress's default, said here on purpose).
  ignoreDeadLinks: false,
  // VitePress would date a guide by its route's file, src/guides/[guide].md: transformPageData dates each page by the
  // file it is written in.
  lastUpdated: false,
  sitemap: { hostname: SITE_URL },
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/pitrus.svg" }],
    // Generated by `pnpm --filter @pitrus/site share-images` from docs/logo/pitrus.svg.
    ["link", { rel: "apple-touch-icon", href: "/apple-touch-icon.png" }],
    // The colour a browser may give its own bar: the page's background, in the system's theme. VitePress keeps one
    // meta per name: each gets an id of its own, which it keys on.
    [
      "meta",
      {
        id: "theme-color-light",
        name: "theme-color",
        media: "(prefers-color-scheme: light)",
        content: BACKGROUNDS.light,
      },
    ],
    [
      "meta",
      { id: "theme-color-dark", name: "theme-color", media: "(prefers-color-scheme: dark)", content: BACKGROUNDS.dark },
    ],
  ],
  locales: Object.fromEntries(
    published.map((language): [string, LocaleConfig<DefaultTheme.Config>[string]] => {
      const t = TEXTS[language.code];
      return [
        language.code === "en" ? "root" : language.code,
        {
          label: language.label,
          lang: language.lang,
          description: t.description,
          ...(language.code === "en" ? {} : { link: prefixOf(language.code) }),
          themeConfig: themeOf(language.code, t),
          markdown: { codeCopyButton: { tooltipText: t.theme.copyCode, copiedText: t.theme.copied } },
        },
      ];
    }),
  ),
  themeConfig: {
    // The horizontal logo holds the name, drawn: no title written beside it, and the name as its alternative text.
    logo: { src: "/pitrus-horizontal.svg", alt: "Pitrus" },
    siteTitle: false,
    socialLinks: [{ icon: "github", link: REPOSITORY_URL, ariaLabel: "GitHub" }],
    search: {
      provider: "local",
      options: {
        // VitePress indexes each page from its file: the English guides have none of their own (the dynamic route
        // serves them from docs/guides), and would be left out of the search. A page that says `search: false` stays
        // out, as without this function.
        async _render(src, env, md) {
          const html = await md.renderAsync(searchedMarkdownOf(src, env.relativePath), env);
          return (env.frontmatter as { search?: unknown } | undefined)?.search === false ? "" : html;
        },
        translations: searchTranslationsOf(TEXTS.en),
        locales: Object.fromEntries(
          published
            .filter((language) => language.code !== "en")
            .map((language) => [language.code, { translations: searchTranslationsOf(TEXTS[language.code]) }]),
        ),
      },
    },
  },
  markdown: {
    // Each heading's link to itself, named in the language of its page (markdown.ts).
    anchor: { slugify, permalink },
    // No emoji shortcodes: the project writes none (AGENTS.md).
    emoji: false,
    // The links to the repository and in the page's language, and the callouts titled in the page's language.
    config: (md) => {
      repositoryLinks(md);
      calloutTitles(md);
    },
  },
  // Each page gets its description, the date its source last changed and the address of that source.
  transformPageData(pageData) {
    const source = sourceFileOf(pageData);
    const lastUpdated = lastChangeOf(source);
    return {
      description:
        pageData.description.trim() === ""
          ? derivedDescription(readFileSync(join(REPOSITORY_ROOT, source), "utf8"))
          : pageData.description,
      editUrl: editUrlOf(pageData),
      ...(lastUpdated === undefined ? {} : { lastUpdated }),
    };
  },
  // Each page preloads the font of its text, which the title of the home page would otherwise swap once loaded; it
  // names its canonical address, the same page in the other languages (English for any other), and what a link to it
  // shows: its own title (the site's name is og:site_name), its description and the share image of its language.
  transformHead({ pageData, title, assets }): HeadConfig[] {
    const font = assets.find((file) => /\/geist-latin-wght-normal\.[\w-]+\.woff2$/u.test(file));
    const preload: HeadConfig[] =
      font === undefined
        ? []
        : [["link", { rel: "preload", href: font, as: "font", type: "font/woff2", crossorigin: "" }]];
    if (pageData.isNotFound === true) {
      return preload;
    }
    const { code, path } = splitPath(pageData.relativePath);
    const url = addressOf(pageData.relativePath);
    const alternates = published.map((language): HeadConfig => [
      "link",
      {
        rel: "alternate",
        hreflang: language.lang,
        href: addressOf(language.code === "en" ? path : `${language.code}/${path}`),
      },
    ]);
    const meta = (property: string, content: string): HeadConfig => ["meta", { property, content }];
    return [
      ...preload,
      ["link", { rel: "canonical", href: url }],
      ...(published.length > 1
        ? [...alternates, ["link", { rel: "alternate", hreflang: "x-default", href: addressOf(path) }] as HeadConfig]
        : []),
      meta("og:type", path === "index.md" ? "website" : "article"),
      meta("og:site_name", "Pitrus"),
      meta("og:title", pageData.title === "" ? title : pageData.title),
      meta("og:description", pageData.description),
      meta("og:url", url),
      meta("og:image", shareImageOf(code)),
      meta("og:image:type", "image/png"),
      meta("og:image:width", "1200"),
      meta("og:image:height", "630"),
      meta("og:image:alt", `Pitrus: ${heroFor(code).text}`),
      meta("og:locale", OG_LOCALES[code]),
      // VitePress keeps one meta per property: the alternate locales get each an id of their own, which it keys on.
      ...published
        .filter((language) => language.code !== code)
        .map((language): HeadConfig => [
          "meta",
          { id: `og-locale-${language.code}`, property: "og:locale:alternate", content: OG_LOCALES[language.code] },
        ]),
      ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ];
  },
  // VitePress writes the page of a missing address without its content: it answers for every address, in every
  // language, and the browser draws it anew for the address it was given, in that address's language, rather than
  // take over a page drawn for another (Vue would find it does not match). Without JavaScript it would stay blank: it
  // gets, for that case, the English page VitePress rendered for it, its language menu leading to each language's
  // home page rather than to a page "404" that does not exist.
  transformHtml(html, _file, { page, content }) {
    if (page !== "404.md") {
      return undefined;
    }
    const app = '<div id="app"></div>';
    if (!html.includes(app) || content.includes("</noscript>")) {
      throw new Error("404.html: VitePress no longer leaves its page empty, or the page holds a noscript element.");
    }
    const homes = content.replace(/href="\/((?:[a-z]{2}(?:-[a-z]+)?\/)?)404"/giu, 'href="/$1"');
    return html.replace(app, `${app}\n    <noscript>${homes}</noscript>`);
  },
  // The logos, copied from docs/logo into the built site; robots.txt; and llms.txt with the guides in Markdown.
  buildEnd(siteConfig) {
    const out = siteConfig.outDir;
    for (const logo of LOGOS) {
      copyFileSync(logo.path, join(out, logo.name));
    }
    writeFileSync(join(out, "robots.txt"), robotsTxt());
    mkdirSync(join(out, "guides"), { recursive: true });
    const guides = guideNames();
    for (const guide of guides) {
      const markdown = readFileSync(join(GUIDES_FOLDER, `${guide}.md`), "utf8");
      writeFileSync(join(out, "guides", `${guide}.md`), guideAsServed(markdown, guide));
    }
    const guideTitles: Partial<Record<string, string>> = TEXTS.en.guides;
    writeFileSync(
      join(out, "llms.txt"),
      llmsTxt(TEXTS.en.description, LLMS_PARAGRAPH, {
        Guides: guides.map((guide) => ({
          title: guideTitles[guide] ?? guide,
          url: `${SITE_URL}/guides/${guide}.md`,
          description: englishDescription(join(GUIDES_FOLDER, `${guide}.md`)),
        })),
        Pages: LLMS_PAGES.filter(({ page }) => existsSync(join(SOURCE_FOLDER, `${page}.md`))).map(
          ({ page, title }) => ({
            title,
            url: `${SITE_URL}/${page}`,
            description: englishDescription(join(SOURCE_FOLDER, `${page}.md`)),
          }),
        ),
      }),
    );
  },
  vite: {
    resolve: {
      // VitePress's home page with a <main> for its root (SiteHome.vue), in the place of its own.
      alias: [
        {
          find: /^.*\/VPHome\.vue$/u,
          replacement: fileURLToPath(new URL("theme/components/SiteHome.vue", import.meta.url)),
        },
      ],
    },
    plugins: [
      interfaceTokens(),
      {
        name: "pitrus-logo",
        configureServer(server) {
          for (const logo of LOGOS) {
            server.middlewares.use(`/${logo.name}`, (_request, response) => {
              response.setHeader("Content-Type", "image/svg+xml");
              response.end(readFileSync(logo.path));
            });
          }
        },
      },
    ],
  },
});
