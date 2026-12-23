# 0026. Check the interface kit on a gallery of its own, refuse native controls in screens, show a 24-hour clock

- Status: accepted
- Date: 2026-12-20
- Amended: 2026-12-20, the lint rule also refuses Reka UI loaded by `import()` (see "Amendment" below)

## Context

ADR 0025 builds the components of the interface as a kit of Pitrus's own on Reka UI, with the look the maintainer chose
on 20/12/2026. Step S26 of the v1 plan builds that kit and moves the screens of S14 and S15 onto it. Three questions were
left to the step:

- where each component shows, with its rule of use, in both themes and both languages, without shipping that page
  to the people who run Pitrus;
- how a check refuses a screen that writes its own control instead of taking the kit's;
- how a time reads. The canvas shows times such as `23:47`; the English locale of `Intl` writes `11:47 PM`, and the
  time field of Reka UI follows the locale unless it is told otherwise, so the same time read two ways on the same
  screen.

## Decision

- **Gallery.** Every component of the kit has its page in a gallery (`apps/web/src/gallery`, at `/gallery/<page>`):
  its rule of use, the patterns it follows, and live examples, with the switches of theme and language of the
  interface. The router declares the route only when Vite does not build for production: `vite` (development) and
  `build:gallery` (`vite build --mode gallery`, into `dist-gallery/`) include it; `build`, the interface that ships,
  leaves the gallery out of its bundles. The gallery's texts are in `apps/web/src/gallery/en.ts` and `fr.ts`, added
  to the translations when the gallery loads, so that the shipped translations do not carry them.
- **End-to-end tests of the kit.** `e2e/kit.spec.ts` runs against `dist-gallery/`, served by the built server with
  its content security policy, in English and in French: axe-core (WCAG 2.2, A and AA) on every page of the gallery
  in both themes, then on each window of the kit once open (dialogs, side panel, palette, menu, lists, calendar,
  popover, tooltip, toast); the keyboard and the ARIA roles of the dialog, the menu, the searchable list, the date,
  time and number fields, the code block and the advanced options; dates west of UTC;
  fonts loaded from the server itself; no console error and no request to another origin. The journeys of the screens
  run the same axe check on each kind of screen, and one checks that the shipped interface serves no gallery.
- **Native controls.** ESLint refuses, in any component outside `apps/web/src/kit`, the elements that the kit
  replaces: `button`, `input`, `select`, `textarea`, `label`, `fieldset`, `dialog`, `details`, `summary`, `option`,
  `optgroup`, `datalist`, `progress`, `meter`, `table`. It refuses an import of `reka-ui` or of any of its subpaths
  (`reka-ui/namespaced`, `reka-ui/vapor` and the others) in any file of `apps/web/src` outside the kit, scripts
  included, any subpath inside it, and there the parts of Reka UI that write a `<style>` element (the viewports of
  Select, Combobox and Autocomplete, the generic `Viewport`, ScrollArea, Splitter, the virtualizers), which the content
  security policy blocks.
- **Rules of use held by the components.** Where a rule can be counted, the component checks it in development: a
  warning in the console when a group of radio buttons exceeds six options or a select twelve. The shipped
  interface carries no such check.
- **Times.** Every time the interface shows is on a 24-hour clock, in both languages: the shared formats of
  `apps/web/src/i18n` and the kit's time field and picker all set `hourCycle: "h23"`. Dates keep the order and the
  words of the locale.

## Consequences

- A screen of S16 to S23 that needs a control the kit lacks adds it to the kit, with its page in the gallery and its
  rule, rather than writing it in the screen; the gallery's axe check then covers it.
- `pnpm e2e` builds the interface twice (`build` and `build:gallery`) and starts two more servers. The gallery's
  pages are checked in a real browser under the real policy, which a component test in a simulated DOM would not
  give.
- The automatic check finds what axe-core can see (names, roles, contrast, structure), not everything a person with a
  screen reader would meet: a review with one stays to do before the release.
- English readers see `23:47` rather than `11:47 PM`: the times in Pitrus are operational (a restore point, the time
  of an event in the audit log), where a 24-hour clock is the habit of the tools that show them.
- The lint rule sees templates only: an element created in a script (`h("button")`, `document.createElement`), a
  `<component :is="'button'">` or a control built from `div` and events is not refused. The screens have none.

## Amendment of 2026-12-20: Reka UI loaded by import() is refused too

`no-restricted-imports` sees import statements only. `import("reka-ui")`, or one of its subpaths, would let a screen
use Reka UI outside the kit, and the kit use a part that writes a `<style>` element, both unseen. A rule of the
repository's own, `local/no-dynamic-reka-ui`, refuses that form in every file of `apps/web/src`, the kit included:
Reka UI is imported statically, in the kit only. `apps/web/test/eslint-config.test.ts` holds a case for it, in a
screen, a script, `src/i18n/index.ts` and the kit.

A `require("reka-ui")` in a CommonJS file under `src` still passes; Vite would not bundle it for the browser.

## Alternatives considered

- **A gallery tool (Storybook, Histoire).** Its own build, configuration and dependencies, and a server of its own
  that the content security policy of Pitrus does not cover, where the kit must hold under that policy.
- **The gallery in the shipped interface, behind a setting.** Pages nobody running Pitrus needs, and texts and code
  in every download.
- **A 12-hour clock in English.** The usual form for English (US) readers, but a restore point read as `11:47 PM` on
  one line and typed as `23:47` in the time field is the kind of mismatch a restore must not have.
- **A list of allowed elements instead of a list of refused ones.** It would refuse every element a screen writes
  for its layout (`section`, `ul`, `p`), and grow with each screen.
