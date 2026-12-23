// What the whole site shares: its address, the repository its links lead to, its languages and the order of the
// guides. The one place that names them (docs/adr/0051).

/**
 * The public address of the site, the project's own domain: the one address AGENTS.md allows in the repository.
 * It gives the canonical address of each page and the sitemap.
 */
export const SITE_URL = "https://pitrus.dev";

/**
 * The repository on GitHub, where the links to the code, the architecture and the ADRs lead.
 */
export const REPOSITORY_URL = "https://github.com/netbolt-dev/pitrus";

/** The branch the links to the repository read. */
export const REPOSITORY_BRANCH = "main";

/**
 * The languages of the site. English is the reference, served at the root; each other language under its code,
 * with every page translated (scripts/translations.ts checks it). `lang` is the language declared on its pages.
 */
export const LANGUAGES = [
  { code: "en", lang: "en", label: "English" },
  { code: "fr", lang: "fr", label: "Français" },
  { code: "es", lang: "es", label: "Español" },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]["code"];

/**
 * The languages served. A language joins this list once each page of the site has its translation: the check of
 * the translations then requires them all, up to date.
 */
export const PUBLISHED_LANGUAGES: readonly LanguageCode[] = ["en", "fr", "es"];

/**
 * The languages the interface speaks, in which `pnpm screenshots` takes the screenshots of the site. A page in another
 * language shows the English ones.
 */
export const SCREEN_LANGUAGES: readonly LanguageCode[] = ["en", "fr", "es"];

/** The screenshots of the interface the site shows, taken by `pnpm screenshots`. */
export const SCREENS = ["restore", "procedure", "restored", "check", "confirm", "protect"] as const;

export type ScreenName = (typeof SCREENS)[number];

/** The guides of docs/guides, in the order of the journey, from the first install to the recovery of Pitrus. */
export const GUIDES = [
  "install",
  "protect",
  "restore",
  "switch-over",
  "alerts",
  "recover-the-tool",
  "security-model",
  "dokploy-versions",
] as const;

export type GuideName = (typeof GUIDES)[number];
