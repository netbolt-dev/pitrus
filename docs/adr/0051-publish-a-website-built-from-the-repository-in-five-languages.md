# 0051. Publish a website built from the repository, in five languages, without measuring anyone

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-21, the comparison as a verified table, and screenshots of a scene of their own (see "Amendment"
  below)
- Amended: 2026-12-21, the restore's animation on the home page (see the second amendment below)
- Amended: 2026-12-22, an image per step in place of the animation, at the maintainer's request (see the third
  amendment below)
- Amended: 2026-12-22, no buttons under the carousel's images, a step chosen stops it (see the fourth amendment
  below)
- Amended: 2026-12-23, the site after its audit: the product in the hero, the figures of the trials, the limits, the
  questions asked before trusting a backup tool, the alerts guide (see the fifth amendment below)

## Context

Pitrus needs a public site: what it does, how it works, how it protects the backups, how it compares, how to support
it, and the guides of `docs/guides`, which follow the screens. A study of the sites of twelve comparable tools (three
self-hosted platforms, the PostgreSQL backup tools, and three independent open-source projects) found that the best
show the real product, explain how it works, and say when to choose something else; that the backup tools inspire
trust by precise documentation; and that a single maintainer cannot keep a blog or pages per audience current.

The maintainer chose, on 2026-12-21: hosting by GitHub Pages, the code of the site in this repository, five languages
from the start (English, French, Spanish, German, Portuguese), and the domain `pitrus.dev`, bought that day.

## Decision

- **VitePress**, in a package of its own, `apps/site` (`@pitrus/site`). It reads the guides of `docs/guides` as they
  are, through a dynamic route: the files of the repository stay their one copy. VitePress belongs to the family of
  the interface (Vue 3, Vite). Version 2, still an alpha release, is pinned: it builds on the Vite of the workspace
  (8), where version 1 would bring Vite 5 back. The site moves to its stable release when it comes out.
- **Eight pages**: home, how it works, security, documentation (the seven guides, in the order of the journey),
  comparison, support, release notes (from `CHANGELOG.md`), legal notice. The architecture and the ADRs are not
  served until they are published: the site links to them on GitHub.
- **Links that hold in both places.** The anchors of the headings follow GitHub's rule, so that a guide's link to one
  of its headings works on GitHub and on the site. A link of a guide that leaves `docs/guides` (to the code, the
  architecture, an ADR, `SECURITY.md`) leads to the file on GitHub, and a page of the site reaches the repository by
  the scheme `repo:`. A link to a page that does not exist, or to a path the repository does not hold, fails the
  build.
- **The theme of the interface**, in light and dark, following the system with a switch. Its colours are read from
  `apps/web/src/style.css` when the site builds, never copied: the build fails if the two themes stop defining the
  same tokens. Geist and Geist Mono are served by the site. Lines rather than shadows, almost no motion, and none for
  whoever asks for less.
- **Screenshots of the real screens**, taken by `pnpm screenshots` (`apps/web/e2e/screenshots.spec.ts`) on the data
  of the end-to-end tests, light and dark, in each language the interface speaks (`SCREEN_LANGUAGES` in
  `.vitepress/site.ts`), never retouched; the pages of a language the interface does not speak would show the English
  ones. They are committed in `apps/site/src/public/screens`, in WebP that Chromium encodes itself (quality 0.9):
  about 45 kilobytes each, half the weight of a PNG, the text still sharp, and no image library.
- **Five languages, guides included.** English is the reference, at the root; French (`/fr/`), Spanish (`/es/`),
  German (`/de/`) and Brazilian Portuguese (`/pt/`, the larger community of the two variants) each under their code;
  the Spanish is a neutral Spanish, the one the interface speaks.
  Each translated page says so, with a link to the English page, which is the reference. A language is published
  (`PUBLISHED_LANGUAGES` in `.vitepress/site.ts`) only once every page and guide has its translation.
- **Translations kept in step.** Each translation records the hash of its English source. `pnpm check` fails, naming
  the files, when a published language lacks a translation, when a source changed since its translation was marked,
  or when a translation changed what it must keep as is: its code blocks, inline code (commands, variables, file
  names), link and image targets, HTML and components, and the anchors of its headings, which it gives explicitly
  (`{#anchor}`) so that links to headings hold in every language. Whoever changes an English page or guide translates
  the change in the same commit, then marks the translations (`pnpm --filter @pitrus/site translations:mark`).
- **The words of the screens**: a translation names the buttons and screens as the interface does in its language
  (`apps/web/src/i18n`), and as the English screens do while the interface does not speak it. It uses the terms the
  glossary gives in its language.
- **Nothing measured, nothing called.** No analytics, no cookie, no font service, no CDN, no request to another host:
  the search index is built with the site. The end-to-end tests check every page for a request to another host.
- **The domain `pitrus.dev`** is the public address of the project, the one address `AGENTS.md` allows in the
  repository: the documentation names it, and the configuration of the site takes it from one place,
  `.vitepress/site.ts`.
- **Publication** by a GitHub Actions workflow (`.github/workflows/site.yml`) that builds the site and deploys it to
  GitHub Pages from `main`; the custom domain is set in the repository's settings, which a workflow deployment needs
  instead of a `CNAME` file.
- **Checked like the rest**: `pnpm check` builds the site and runs its lint, unit tests and the check of the
  translations; `pnpm e2e` visits every page of every published language, light and dark, with axe-core.

## Consequences

- A guide and the site change in the same commit, and a guide changed in English blocks `pnpm check` until its four
  translations follow: each change of a guide costs its translations.
- VitePress 2 is an alpha: an upgrade may change its configuration, and the move to its stable release may ask for
  changes. Version 1.6 is the fallback, at the cost of a second Vite in the workspace.
- The screenshots age with the screens: `pnpm screenshots` takes them again, and a change of a screen shown on the site
  should come with new ones.
- With no analytics, the project does not know its audience; the site needs no consent banner and declares no
  personal data beyond what its host receives.
- Until the GitHub organization exists, the links to the repository lead to a placeholder (`TODO(V6)`).

## Alternatives considered

- **Docusaurus**, which versions documentation natively: Pitrus supports one version at a time, and it is a React
  project beside a Vue one.
- **A hosted documentation service** (Mintlify): the site must build from the repository alone, without an account
  elsewhere.
- **The configuration in `docs/.vitepress`**, making `docs/` the root of the site: the site would mix its pages and
  translations with the architecture and the internal documents, and escape the checks of a workspace package.
- **A site in English only**, as the study recommended at first: the maintainer chose five languages, whose cost the
  check of the translations keeps bounded.
- **A cookie-free analytics service on Dokploy**: a service to run and a notice to write, for a number nobody needs
  yet.
- **Retouched or drawn screenshots**: they drift from the product; real screens, taken by a command, follow it.

## Amendment of 2026-12-21: a verified comparison, drawings, and screenshots of a scene of their own

The maintainer found the first site too long, its comparison unclear, and its screenshots blurred and mostly text.

- **The comparison** opens on one table: the tools in columns, Pitrus first and quietly marked, the criteria in rows,
  grouped, each a benefit for the person. Each cell is yes, partly, no or not documented, by a mark of its own shape
  and never a colour alone, and names the official page that proves it, with the date it was read
  (`.vitepress/theme/comparison.ts`); a unit test refuses a cell without a source or a partial answer without its
  note. Each tool then gets a short "choose it when", Pitrus's limits included. No page of its own per tool.
- **Drawings** carry what prose carried: how Pitrus works, the restore in four steps, and what pgBackRest asks of a
  database of Dokploy beside what Pitrus asks. They are components of the theme, in both themes, their texts in each
  language's texts of the site.
- **The screenshots** come from a scene of the server's development entry made for them
  (`PITRUS_E2E_SCENE=screenshots`: realistic databases with several days of backups and no gap), no longer from the
  data of the end-to-end tests, which stay as they were. They are taken at twice the pixels of the CSS, cropped to
  what matters, in WebP at quality 0.8; their sizes go to `.vitepress/screens.json`. A screenshot illustrates a step;
  a screen made mostly of text never opens a page. The overview is not shown until its screen is redesigned.

## Amendment of 2026-12-21: the restore's animation on the home page

The maintainer wanted the home page to show that restoring a database is simple and calm: four gestures, no command,
the original untouched.

- **The restore in four steps** opens the home page beside an animation of a loop of 8 to 10 seconds: the real screens
  of the interface, in fades, a pointer going where the person clicks, and the card of the step shown lit
  (`RestoreAnimation.vue`, its timeline in `restore-animation.ts`). No video file: the frames are screenshots taken by
  `pnpm screenshots` on the same scene, in each language the interface speaks and both themes, so that it follows the
  interface; the places of the pointer are read on the screens by the same run (`.vitepress/screen-points`).
- **It never sells a duration.** Its time is sped up, and a badge says so; while it shows the restore itself, it says
  how long one really takes for a small database.
- **It plays only when seen**, stops while its tab is hidden, has a button to pause it (WCAG 2.2.2), and stays one
  picture for whoever asks for less motion. The cards carry the steps alone: the animation adds nothing they do not
  say, and nothing in it blinks.
- **Its frames share one size**, each cropped down the screen at a heading or a button, so that none leaves its box
  half empty; the scene gives the restored database tables to show.
- **Its weight** stays bounded: about 1.3 MB more pictures in the repository for its five languages and two themes, at
  twice the pixels; the pictures of a frame load once the animation first plays, in the visitor's theme only.

## Amendment of 2026-12-22: an image per step in place of the animation

The maintainer asked for it: no pointer that clicks, and not always in the right place, but one plain image per step,
each shown four seconds before the next.

- **The restore in four steps** opens the home page beside four images, one per step, each the screen of the interface
  as it shows at that step (`RestoreCarousel.vue`, its slides in `restore-carousel.ts`): the minute chosen, the day lit
  in the calendar; the restore done and the restored database running next to the original, each of its tables with
  its rows; the check before a copy back, with what it would remove; and the copy back confirmed, the original's name
  typed. They are screenshots taken by `pnpm screenshots` on the same scene, in each language the interface speaks and
  both themes, all of one size so that the page does not jump, each cropped so that its screen fills it.
- **It shows each step four seconds**, then the next, the fourth followed by the first, in fades, only while seen and
  while its tab is shown. It stops while the pointer rests on it or the focus is in it, and at its button (WCAG 2.2.2);
  for whoever asks for less motion it starts stopped, without fades. The four step cards are its navigation: the card
  of the image shown is lit, and a card shows its own image; arrows go one image on or back. Each image is named for
  whoever cannot see it. The image narrows on a short window, so that the section's heading, the four cards and the
  whole image fit in one window; on a narrow screen the cards give way to four numbered buttons with the step shown
  under them, so that the step and its image fit in one screen of a phone.
- **The four cards are as high as each other and aligned**, at every width. The site's own lists of cards, steps or
  facts no longer take the spacing VitePress gives the items of a page's lists, which put every card after the first
  8 px lower.
- **It sells no duration.** Nothing in it is sped up; under the restore's image it says how long one really takes for
  a small database.
- **It replaces the animation and what only the animation needed**: the pointer, the places it went to
  (`.vitepress/screen-points`), and the screen of the copy back done, which `pnpm screenshots` no longer takes.

## Amendment of 2026-12-22: no buttons under the images, a step chosen stops the carousel

The maintainer asked for it: the three buttons under the carousel's images, to pause it and to go one image back or
on, go.

- **The steps are its only navigation**: the four cards on a wide screen, the four numbered buttons on a narrow one.
  The rest stays as the third amendment has it: four seconds per step, the fourth followed by the first, stopped while
  the pointer rests on it, while the focus is in it and while its tab is hidden, and stopped from the start for whoever
  asks for less motion.
- **A step chosen stops the carousel for the rest of the visit of the page**, a card clicked or a number touched: the
  person has taken the lead. It stands for the pause button as the way to stop the moving images that WCAG 2.2.2 asks
  for, and it is the one way on a touch screen, where no pointer rests on the carousel.
- **The line on how long a restore really takes** stays under the restore's image, alone on its row, which keeps its
  place under every image so that the page does not move from one to the next.

## Amendment of 2026-12-23: the site after its audit

The maintainer asked for an audit of the site against its competitors and against developer-tool sites known for their
care, then left the changes to the sessions, with adversarial reviews. The audit found a site that tells the truth and
shows the real screens, but opens on the logo, gives no figure, says little of its limits, and leaves unanswered the
questions a person asks before trusting a backup tool with a production database.

- **The home page opens on the product.** Its title, the line under it and its buttons, centred, without an image:
  the horizontal logo stays in the bar above, and the restore's carousel follows at once, as the picture of the
  product. The stacked logo no longer stands in the hero.
- **Its first button follows the releases**: "Read the documentation" before the first release, "Install on Dokploy"
  once `CHANGELOG.md` lists one, so that the site never sends anyone to install what cannot be pulled yet. The facts
  under the buttons say the latest version and its date, read from the same file, or that there is none yet, in
  Geist Mono. The same two buttons end the page.
- **Why Pitrus starts from the problem**: a dump brings back the last dump, and loses what was written since. Six
  benefits follow, each a title and a sentence: the database's own image, backups the server cannot open on its own,
  no SSH, the original kept running, alerts, an index signed and checked every minute. The hero's line says the same,
  no more: whoever holds the master key opens the backups with age alone, and a restore lends the server the keys of
  what it reads.
- **Figures, measured and dated**: from a write to the moment it can be restored, one to two minutes; a small database
  restored in 60 to 74 seconds; 10.8 GB restored to a minute in 10 to 20 minutes, longer with more log to replay;
  PostgreSQL 15 to 19 each restored end to end before a release. Each comes from the architecture and its ADRs, with a
  link to how Pitrus works, which gives each and what it costs the server. A figure that the trials no longer measure
  leaves the page.
- **What it does not do says the limits a person must know first**: no switchover on its own, no restore of a single
  table, a restore to a whole minute and not to a second, no restore once the database's server is lost in this
  version, no high availability, PostgreSQL 15 to 19 checked on one release of Dokploy (on another, Pitrus warns
  while it holds a Dokploy key, and refuses nothing), and one copy, in one bucket.
- **The carousel** shows each step seven seconds, the time to read its title and note, with a bar along the lit step
  for the time left while it turns, and a line under the steps that says a step chosen stops it. The slide grows with
  the window, up to its own size, as long as the section's heading, the cards, the slide and the line under it fit in
  one window. On a narrow screen, each slide shows the part of its screen that matters, in a box five fourths as high
  as wide, large enough to read, where the whole screen would be drawn at a third of its size. Before the page runs,
  the first slide alone has its picture, in the system's theme; once it runs, the visitor's theme alone is fetched.
  The other slides' pictures are fetched once the carousel is seen or reached. Under the restore's slide: "In the
  trials: 60 to 74 seconds for a small database". On a phone, the step shown under the numbers keeps the height of
  the longest, so that the slide stays in place while the carousel turns. From 880 px, the steps stand beside the
  slides, as a list, each card as high as the tallest, as the four cards are at every width (amendment of
  2026-12-22), and one slide fades into the next.
- **How it works answers the questions asked before trusting a backup tool**, under "Before you trust it": how much
  data can be lost, the loss of the database's server, reading the backups without Pitrus, the duration and the disk
  of a restore, what it costs the database, how to know a backup restores, the S3 providers, telemetry (none), how a
  release is tested. It names the three ways Pitrus reaches Dokploy as the interface does, and the images it restores.
  It says what is not proven yet, as the architecture and the plan do: TimescaleDB's image, which no test restores, a
  restart of the whole server, passkeys outside Chromium, and the lifecycle rules of the guide on a hosted bucket; and
  that a restore leaves the applications running while a switchover stops them, 14 to 24 minutes for a copy back of
  the 10.8 GB database.
- **The comparison** gains a row, the restore once the database's server is gone, and corrects a cell: since its
  v0.31.1, Dokploy restores a backup file only into the service whose backups wrote it
  (`assertBackupFileInService`), into the database of that service the person names, which may be a second one made
  first, and no longer into another service; after the server is lost, only into a new service given the lost one's
  app name, from backups written without a prefix. A hostile review then read each cell against its source again: the
  row on encryption asks whether what writes the backups holds a key to open them; maturity counts two years in
  production since the first release; a tool that backs up in parallel in one of its modes only is marked partly, as
  is one that leaves the check of the restored data to the person; a restore next to the original that the person
  makes by hand with a tool's own commands is marked yes, as one in place or after the loss of the server already
  was; and a cell no source settles stays not documented. A cell may
  give the date its source was read; the line over the sources then gives the first and the last. The table fits the
  page from 768 px; from 960 px, the row of the tools' names stays in view down the table; on a phone, part of the
  next tool shows, and the table's edge fades while more is to its right.
- **The guides**: an eighth guide, Respond to an alert, one section per alert with what it means and what to do; the
  callouts of GitHub's form (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`),
  read as they are on GitHub and titled in the page's language on the site, which a translation keeps as they are and
  in the same order; in the installation guide, the whole journey at a glance and the reference of the service's
  variables; in the restore guide, how to practise a restore.
- **Support opens on where to get help**: a question, a bug, a vulnerability, each to its place, before the funding of
  the maintenance.
- **The engine's tests restore PostGIS and pgvector** with their extensions and indexes (ADR 0013, amendment of
  2026-12-23): the site says Pitrus restores images built on the official one because the tests prove it.
- **What a page gives those who read it elsewhere**: its own description, from its front matter or its first
  paragraph; the cards of Open Graph and Twitter, titled with the page's own title, with an image per language drawn
  from the logo, the home page's title and the restore's screen (`pnpm --filter @pitrus/site share-images`, which a
  test checks against its inputs); the colour a browser gives its bar, the page's background in each theme; the
  English page as the default of each address (`x-default`); an icon for a phone's home screen; `robots.txt`, and
  `llms.txt` with the guides served in Markdown beside their pages; the date each page last changed in git, and a
  link to propose a change to it.
- **An address that does not exist** answers in the visitor's language, with a link to the home page of each language,
  and reads without JavaScript in English.
- **No font of VitePress's own theme** reaches the visitor: Inter was still preloaded on every page, through an import
  of the default theme with its fonts; the site's own, Geist, is preloaded instead. The footer lines up with the text
  of the page at every width.
- **Every page keeps the same bar**, the home page included, and the release notes and the legal notice show the
  sidebar that lists them, as the guides do. The home page and the missing page each have their `<main>`, the home
  page through a copy of VitePress's own (`SiteHome.vue`), which a test compares with the installed VitePress at each
  upgrade. The search finds the English guides, which VitePress left out of its index, their pages served from
  `docs/guides` by a route.
- **The theme speaks the page's language in every part**: the copy button of a block of code, and each heading's link to
  itself, named for assistive technologies, which VitePress names in English on every page. The button takes the words
  of each language through VitePress's own option per locale; the headings' links are drawn as VitePress draws them, by
  the site's own function, with a name in the page's language.
- **A last review at every width** found what the bar, the tables and the hero did between the widths the tests
  measured, and each is now measured in every language (`e2e/layout.spec.ts`): the bar keeps the five pages of its menu
  from 768 to 1279 px, beside a guide's sidebar too, with the search shown as its magnifier and the links closer, and
  from 1040 px its languages, appearance and GitHub beside them, so that a wider window never shows fewer; the
  comparison has no bar of the outline pinned over its row of names from 960 to 1279 px, as it has no outline beside it,
  and its site's bar then paints its own surface, which VitePress leaves to that bar; Pitrus's column there is wide
  enough for its badge on one line in every language, a line of text in the accent below 960 px, and the names of the
  tools and products in its cells stay whole, which German's hyphenation would cut; the hero's facts make one row from
  960 px, never wrapped, the
  German and Spanish ones shorter, and one per line below; the notice of a translation keeps the home page's gutters and
  draws its link as one; the figures' labels break inside their cells and stand level along a row; a name in code in a
  table's first column stays whole; a page's date goes under its link to suggest a change where both do not fit; the
  titles balance their lines, none leaving a word alone from 480 px; the outline's menu ends within the window, its long
  headings wrapped; How it works lists its sections alone in its outline, which then fits a laptop's screen, the
  questions staying in the page; and a screenshot says that it opens at its full size, by a mark in its corner and its
  link's name.
- **The keyboard** reaches nothing it cannot see (`e2e/focus.spec.ts`, WCAG 2.4.7 and 2.4.11): the window keeps clear
  the height of the bars that stay at its top, so that what a key focuses, the content "Skip to content" leads to and
  the heading an anchor leads to land under them, the headings where VitePress places them; a block of code that
  scrolls takes its ring around its frame, which cut the ring of its own; and the outline's links end where their rings
  end. A phone's browser colours its bar in the appearance the visitor picked in the bar's switch, not only the
  system's.
- **Before the first release**, a line under the home page's steps of installation says that no release exists yet and
  that the installation guide says how to build the template's image from the repository. It goes with the first
  release, as the buttons change.

## Amendment of 2026-12-23: TimescaleDB tested

The engine's suite now restores TimescaleDB's image, and copies it back (ADR 0013 and ADR 0029, amendments of
2026-12-23). The site no longer counts it among what is not proven yet: the line of the home page on the database's
image, the comparison's cell and limits, How it works and the guide Protect a database name it with the images the
tests restore, and the guide Switch over says what a copy back of TimescaleDB asks for and what it leaves.

## Amendment of 2026-12-23: three languages for the first version

At the request of the maintainer, the site speaks English, French and Spanish for the first version, as the interface
does (ADR 0043, amendment of the same day): five languages were too many to keep, each change of a guide asking for four
translations. German (`/de/`) and Brazilian Portuguese (`/pt/`) leave the site with their pages, the texts of their
menus in `.vitepress/i18n`, their share images and their screenshots; `LANGUAGES`, `PUBLISHED_LANGUAGES` and
`SCREEN_LANGUAGES` in `.vitepress/site.ts` hold the three. The rules that German's long words asked for go with it: the
hyphenation of the comparison's cells and of the figures' labels. The end-to-end tests that went through German, the
longest language, go through French and Spanish. The site is not published yet: no address of those languages needs a
redirect.

A change of an English page or guide now asks for two translations. A language comes back as one is added: every page
and guide translated before it joins `PUBLISHED_LANGUAGES`, and the interface in the same language. The removed files
stay in the history of the repository.

## Amendment of 2026-12-23: the address of the repository, and the contact

The GitHub organization exists: `netbolt-dev`. `REPOSITORY_URL` in `.vitepress/site.ts` is the address of the
repository, `https://github.com/netbolt-dev/pitrus`, and its placeholder is gone. The contact address of the project,
in the legal notice and in the code of conduct, is `contact@pitrus.dev`, on the domain of the site. The workflow that
publishes the site still refuses the placeholder left, the publisher of the legal notice.

## Amendment of 2026-12-23: the publisher

The legal notice names its publisher, the maintainer, in each language: no placeholder is left. The workflow keeps its
check, for the next text that would wait for one.

## Amendment of 2026-12-23: the site opens after the first version is tried

The site is not deployed yet: the maintainer opens it once the first version runs on their own servers. The workflow
builds and checks it on every push, and deploys it only once the repository variable `PITRUS_SITE` is `enabled`, as
`PITRUS_RELEASES` does for the images.
