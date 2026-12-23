# 0025. Build the components of the interface as a kit of Pitrus's own on Reka UI

- Status: accepted
- Date: 2026-12-20

## Context

The screens of steps S16 to S23 need the same components again and again: selects, searchable lists, multiple
choice, date and time pickers, dialogs, menus, tooltips, toasts, tabs, switches. `apps/web` (S14, S15) is Vue 3 with
no component library: each screen writes its own controls.

The maintainer chose the look of the interface on a design canvas, outside the repository, on 20/12/2026: the two tones
of the logo, a dark and a light theme, the Geist and Geist Mono typefaces, few words on screen. Each component of its kit
follows the pattern that the most used tools have made familiar, with a rule of use drawn from published guidance
(NN/g, the WAI-ARIA Authoring Practices of the W3C, GOV.UK, the design systems of GitHub and Vercel). For example:
radio buttons up to six options, a select up to about twelve, a search beyond; a switch only for a change that applies
at once; a date that can always be typed; a toast only to confirm what the person just did.

The behaviour of these patterns is the costly part to get right: focus held and given back by a dialog, keyboard in a
combobox and a menu, roles and states read by a screen reader, positioning of a popup, segments of a time field. The
web e2e tests already fail on any console error, such as a style that the content security policy blocks (ADR 0004).

Checked on 20/12/2026:

- Reka UI 2.12.0 (formerly Radix Vue, the Vue port of the Radix primitives), MIT, needs Vue 3.5.22 or later; the
  interface has Vue 3.5.47. It ships its primitives unstyled, with the keyboard, focus and ARIA behaviour of the W3C
  patterns, including Select, Combobox (single and multiple), DropdownMenu, Dialog, AlertDialog, Popover, Tooltip,
  Toast, Tabs, Switch, Checkbox, RadioGroup, ToggleGroup, Calendar, DateField, DatePicker, DateRangePicker and
  TimeField. Its dates come from `@internationalized/date`. 15.5 million npm downloads in the month to 18/12/2026. It
  is the layer under shadcn-vue and Nuxt UI.
- Four of its primitives render a `<style>` element to hide a scroll bar: the viewports of Select, Combobox and
  ScrollArea, and a generic `Viewport`. The Splitter adds one by script. Under the policy of ADR 0004 (`style-src 'self'`, no
  `'unsafe-inline'`), the browser blocks them. Every other style it sets goes through Vue's bindings, that is through
  the CSSOM, which the policy allows.

## Decision

The components of the interface form a kit of Pitrus's own, in `apps/web`, built on Reka UI. Reka UI gives the
behaviour; the kit gives the look, the words and the rules of use, as the design canvas sets them. Screens use the
kit's components, never a Reka UI primitive directly, and never a control of their own for a pattern the kit has.

- **Look.** The colours, spacing, radii and typefaces are CSS custom properties of `apps/web/src/style.css`, one set
  per theme. Geist and Geist Mono are served by Pitrus itself, from the font files of a package, never from a font
  service: the policy allows nothing from another origin.
- **Words.** Every text of a component, its accessible names included, comes from `apps/web/src/i18n` by `useTexts`,
  in English and in French. Dates and times use the locale of the screen and show local time (section 7); the UTC
  time appears where the screens show it.
- **Rules of use.** Each component of the kit carries its rule in a comment, so that a screen picks the right one:
  the number of options picks between radio buttons, a select and a searchable list; a switch only applies at once,
  otherwise it is a checkbox; a segmented control changes a view, never a form; a toast only confirms, never reports
  an error; a tooltip never holds information the task needs; a destructive gesture asks for the typed name of what
  it touches.
- **Content security policy.** It stays as ADR 0004 sets it. The kit does not use a primitive whose `<style>` element
  the policy would block, or it gives the policy the hash of that element's exact content (`'sha256-…'`) and puts the
  rules it carries in the kit's own stylesheet. The e2e test that fails on a console error keeps watching for it.
- **Version.** Reka UI is pinned to an exact version, like every dependency. A new version is taken after the e2e
  tests pass in both languages.

## Consequences

- The steps that build screens (S16 to S23) compose the kit's components instead of writing controls, and their
  e2e tests drive the same roles everywhere.
- Reka UI and its nine direct dependencies enter the interface (Floating UI, VueUse, TanStack Virtual, `@internationalized/date`
  and `@internationalized/number`, and small utilities). It runs in the browser that unlocks the keys (ADR 0007, 0011):
  its version is pinned, its updates read, and the policy forbids it any other origin.
- Reka UI's text defaults (for example the names of a calendar's buttons) are English: the kit passes the texts of
  `i18n` to every primitive that shows or announces one, which a test in French checks.
- The time picker of the canvas (a typed field and two columns) maps to Reka UI's TimeField for the typed segments;
  the columns are the kit's own, on its Listbox.
- Risk: Reka UI changes a primitive's markup or roles in a minor version. The pin and the e2e tests catch it before
  an update lands.

## Alternatives considered

- **Every component by hand.** Full control and no dependency, but the dialog, combobox, menu, popup positioning and
  date segments are the hardest parts to make accessible, and each would need its own tests against screen readers.
- **Headless UI** (Tailwind Labs, `@headlessui/vue` 1.7.23, as many downloads). About ten components: no
  tooltip, toast, checkbox, calendar, date or time field. Its last stable version, 1.7.23, dates from September 2024.
- **Ark UI** (`@ark-ui/vue` 5.40.3, MIT, on the Zag.js state machines). The same API for React, Solid and Vue, which
  Pitrus does not need; 0.26 million downloads in the month, sixty times fewer than Reka UI.
- **A styled library** (PrimeVue, Vuetify, Nuxt UI). It brings its own look, which the kit would have to undo, and
  for Nuxt UI, Nuxt and Tailwind.
