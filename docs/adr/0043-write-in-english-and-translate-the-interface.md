# 0043. Write the code and the public documentation in English, and translate the interface

- Status: accepted
- Date: 2026-12-21

## Context

Pitrus is an open-source project meant for anyone who runs Dokploy, wherever they are, and its first maintainer and
first users speak French. The design started in French, in the specification (`docs/specification.md`), while the
repository is private. Contributors, reviewers and coding agents read the code, its comments and its history; the
people who install Pitrus read its screens and its guides.

## Decision

- **English** for the code, the identifiers, the comments, the commits, the titles of pull requests, the README and
  the public documentation, the ADRs and the guides included.
- **A translatable interface from its first screen**: English by default, French complete. Every text of a screen
  comes from `apps/web/src/i18n` through `useTexts`, English in `en.ts` and French in `fr.ts`. `pnpm check` refuses a
  text written in a template and a key missing in French; a text built in a script goes through `t` too.
- **One vocabulary**: the glossary (`docs/glossary.md`) gives each notion its English name, for the code and the
  screens, and the French term of the specification.
- **The French specification while the repository is private.** The specification and `CLAUDE.md` stay in French
  until then. The specification is translated into `docs/architecture.md`, and its decisions into ADRs; before the
  repository becomes public, the French specification leaves it (its history keeps it), and `CLAUDE.md` keeps only
  its reference to `AGENTS.md`.

## Consequences

- Anyone can read and review the code; French speakers lose nothing on the screens.
- Every screen costs two texts, and a new language costs one file of texts: the check of missing keys extends to it.
- Until the specification leaves, two documents describe the architecture: the French one stays the source of truth
  until the translation replaces it, and a decision that changes must change both.
- Dates and times follow the locale of the screen, in local time; times are stored and passed in UTC.

## Alternatives considered

- **French everywhere.** It would close the project to most contributors and users.
- **An interface in English only.** Its first users work in French, and adding a language later means finding every
  text written in a screen.

## Amendment of 2026-12-21: the interface in five languages

At the request of the maintainer, step S29 makes the interface as complete in Spanish, German and the Portuguese of
Brazil as it is in French, like the public website, which speaks the same five languages:

- **The languages**: English, the reference and the language of last resort, French, Spanish, German and Brazilian
  Portuguese, each in its own file of `apps/web/src/i18n` (`en.ts`, `fr.ts`, `es.ts`, `de.ts`, `pt-br.ts`). The
  Spanish is neutral, read in Spain and in Latin America alike. The Portuguese is Brazil's, the widest public among
  those who host their own tools: the page declares `pt-BR`.
- **The choice of the language** keeps its rule: the language chosen on the device, or else the first language of the
  browser that the interface speaks, or else English. A language of the browser is matched by its primary subtag, so
  that `es-MX` reads the Spanish and any Portuguese, `pt-PT` included, the Portuguese of Brazil. The selector offers
  the five languages, each written in its own language.
- **One register per language**, consistent with the French "vous", and written in the glossary: "usted" in Spanish,
  "Sie" in German, "você" in Brazilian Portuguese; buttons and menu entries are infinitives or nouns.
- **The glossary** gives each notion its Spanish, German and Brazilian Portuguese terms beside the English and the
  French, and the words each language keeps as they are, as French keeps "passkey". The translations of the website
  follow it too.
- **What stays as it is in every language**: the values of a text, commands, environment variables, product names,
  the marks Pitrus writes into the platform, and the names of the platform's own screens in the instructions of manual
  mode, which the platform shows in English. A typed confirmation of a destructive procedure compares a name, never a
  word of the language; the one word typed to replace an account key is the word the screen shows, in its language.
- **The checks**: the type checker holds every key in every language; `pnpm check` refuses an empty text, a value
  missing or added, a text left identical to the English but those the test lists with their reason, a notion of the
  platform outside its keys, and a word to type that is not in lower case. The whole end-to-end suite stays in
  English and in French; a journey through each screen and its dialogs, and the page of a refused start, run in the
  five languages and fail on a text left in English, a key shown in place of a text, or a text past its place.
- **What stays in English**: what a person reads outside the interface, such as the alert messages sent to a channel,
  the logs of the server and of the agent, and the guides of `docs/guides`, which the website translates. The
  gallery of the kit shows the five languages; its own end-to-end tests, accessibility included, stay in English and
  in French.

Every text of a screen now costs five texts: a new text goes into the five files at once, translated in the words of
the glossary.

## Amendment of 2026-12-23: three languages for the first version

At the request of the maintainer, the interface speaks English, French and Spanish for the first version, and the public
website the same three (ADR 0051, amendment of the same day). Five languages were too many to keep: every text of a
screen cost five texts. German and Brazilian Portuguese leave the interface:

- **The languages**: `en.ts`, `fr.ts` and `es.ts` of `apps/web/src/i18n`, and the texts of the gallery in the same
  three; `de.ts` and `pt-br.ts` are removed, with their flags. The selector offers the three languages.
- **The choice of the language** keeps its rule. A language the interface no longer speaks, kept on a device by an
  earlier choice, gives way to the first language of the browser that the interface speaks, or else to English: a
  browser set to German or Portuguese alone now reads English.
- **The glossary** keeps the English, French and Spanish terms of each notion, and the register and the kept words of
  French and Spanish.
- **The checks** stay the same: a journey through each screen and its dialogs, and the page of a refused start, run in
  the three languages.

Every text of a screen now costs three texts: a new text goes into the three files at once. The removed files stay in
the history of the repository: a language that comes back is complete before it ships, its register and its terms in the
glossary, and the website speaks it too.
