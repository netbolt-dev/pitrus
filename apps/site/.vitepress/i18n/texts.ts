// The texts of the site outside its pages: the menus, the parts of the theme, the components. One file per language,
// each a SiteTexts, so that the type checker refuses a missing text. The pages themselves are Markdown files.
import type { CellValue, GroupId, RowId } from "../theme/comparison.ts";
import type { GuideName, ScreenName } from "../site.ts";

export interface SiteTexts {
  /** The description of the site, for search engines and link previews. */
  description: string;
  nav: {
    howItWorks: string;
    security: string;
    docs: string;
    comparison: string;
    support: string;
  };
  sidebar: {
    /** The page that lists the guides. */
    overview: string;
    guides: string;
    about: string;
    releases: string;
    legal: string;
  };
  /** The title of each guide, as the sidebar lists it. */
  guides: Record<GuideName, string>;
  /** The facts under the buttons of the home page. */
  facts: {
    /** Before the first release. */
    status: string;
    /** Once a release exists: {version} and {date}, the latest's, read from CHANGELOG.md. */
    release: string;
    license: string;
    platforms: string;
  };
  /** The buttons of the home page, under its title and at its end. */
  /** Under the installation's steps on the home page, while no release exists; {link} leads to the install guide. */
  beforeRelease: {
    text: string;
    link: string;
  };
  actions: {
    /** Once a release exists: to the install guide. */
    install: string;
    /** Before the first release: to the guides. */
    documentation: string;
    howItWorks: string;
  };
  /** Why Pitrus, on the home page: six benefits, each a title and a sentence or two. */
  why: {
    items: readonly { title: string; text: string }[];
  };
  /**
   * The figures of the home page: each a value, its unit apart when it has one, and what it measures, by design or in
   * the trials.
   */
  numbers: {
    items: readonly { value: string; unit?: string; label: string }[];
    /** Under the figures: {link} is replaced by a link to how it works, whose text is `link`. */
    note: string;
    link: string;
  };
  footer: {
    sourceCode: string;
    releases: string;
    reportVulnerability: string;
    legal: string;
    license: string;
    /** Pitrus is built for Dokploy, without a link to the Dokploy project. */
    independence: string;
  };
  /** The notice of a translated page. {link} is replaced by a link to the English page, whose text is `link`. */
  translation: {
    notice: string;
    link: string;
  };
  /** The screenshots: what each shows, for whoever cannot see them. */
  screens: Record<ScreenName, string>;
  /** Said of a screenshot's link to its picture, for assistive technologies. */
  screenFullSize: string;
  /** The diagram of how Pitrus works: four places, and what goes from one to the next. */
  diagram: {
    title: string;
    database: string;
    databaseNote: string;
    /** From the database to the agent. */
    replica: string;
    agent: string;
    agentNote: string;
    /** From the agent to the bucket. */
    encrypt: string;
    bucket: string;
    bucketNote: string;
    /** From the bucket to the restored database. */
    restore: string;
    restored: string;
    restoredNote: string;
    interface: string;
    interfaceNote: string;
  };
  /** The restore, in the steps the person goes through. */
  restoreSteps: {
    title: string;
    steps: readonly { title: string; note: string }[];
  };
  /** The restore's carousel beside the steps, one slide per step: its name, and what it says of time. */
  carousel: {
    label: string;
    /** What a screen reader calls the carousel, and each of its slides. */
    carousel: string;
    slide: string;
    /** Shown under the slide of the restore itself: how long one really takes. */
    realTime: string;
    /** Under the slides while the carousel turns on its own: how to stop it. */
    hint: string;
  };
  /** What it takes to run pgBackRest on Dokploy, beside what Pitrus takes. */
  setup: {
    title: string;
    setUp: string;
    restore: string;
    pgbackrest: { name: string; setUp: readonly string[]; restore: readonly string[] };
    pitrus: { name: string; setUp: readonly string[]; restore: readonly string[] };
  };
  /** The comparison table: the tools in columns, the criteria in rows, grouped. */
  comparison: {
    caption: string;
    /** The name of Dokploy's own backups, as a column's header. */
    dokploy: string;
    /** The header of the column of criteria. */
    criterion: string;
    /** The badge of the column of Pitrus. */
    highlight: string;
    values: Record<CellValue, string>;
    groups: Record<GroupId, string>;
    rows: Record<RowId, string>;
    /** The note under a cell, by `<row>.<tool>`: what a partial answer means, or what qualifies an answer. */
    notes: Record<string, string>;
    /** The line under the table: {date} is the date the sources were read. */
    sources: string;
    /** The same, when the sources were read on several dates: {first} and {last}. */
    sourcesBetween: string;
    source: string;
  };
  /** The parts of the theme of VitePress. */
  theme: {
    outline: string;
    previous: string;
    next: string;
    appearance: string;
    switchToLight: string;
    switchToDark: string;
    menu: string;
    returnToTop: string;
    changeLanguage: string;
    mainNavigation: string;
    moreOptions: string;
    skipToContent: string;
    notFoundTitle: string;
    notFoundQuote: string;
    notFoundLinkLabel: string;
    notFoundLinkText: string;
    search: string;
    searchLabel: string;
    searchDetails: string;
    searchReset: string;
    searchBack: string;
    searchNoResults: string;
    searchSelect: string;
    searchSelectKey: string;
    searchNavigate: string;
    searchUpKey: string;
    searchDownKey: string;
    searchClose: string;
    searchCloseKey: string;
    /** Before the date a page last changed. */
    lastUpdated: string;
    /** The link to the page's source in the repository. */
    editLink: string;
    /** The button of a block of code that copies it, and what it says once it did. */
    copyCode: string;
    copied: string;
    /** The name of a heading's link to itself, for assistive technologies; {title} is the heading's. */
    permalink: string;
  };
  /** The titles of the callouts of the guides (GitHub's alerts: > [!NOTE] and the four others). */
  callouts: {
    note: string;
    tip: string;
    important: string;
    warning: string;
    caution: string;
  };
}
