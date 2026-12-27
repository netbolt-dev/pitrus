# Contributing to Pitrus

Thank you for your interest in Pitrus. This guide explains how to set up the repository, the conventions every change
follows, and how a pull request is reviewed. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

Found a vulnerability? Do not open an issue: report it privately, as [SECURITY.md](SECURITY.md) explains.

## Before you start

Questions and ideas go to the repository's discussions; bugs and precise requests to issues, through their forms.

For anything larger than a small fix, open an issue first and describe the problem you want to solve. Agreeing on the
approach before writing code saves everyone time, and the first version of Pitrus follows a plan that may already
cover your idea.

## Prerequisites

- **Node.js**, at the version in [`.nvmrc`](.nvmrc): `nvm use` picks it. Installing with another version fails.
- **pnpm**, at the exact version in the `packageManager` field of [`package.json`](package.json), installed with npm
  under the Node.js version above: `npm install --global pnpm@<version>`. Node.js no longer ships corepack since
  version 25. A pnpm 10 or 11 installed this way, at another version, stops with an error instead of downloading the
  right one (settings of [`pnpm-workspace.yaml`](pnpm-workspace.yaml)); the `pnpm` of corepack, on an older Node.js
  where it is enabled, downloads it.
- **gitleaks**, **actionlint**, **zizmor** and **age** (1.3 or later, with `age-keygen`) in your `PATH`: `pnpm check`
  runs them all, and the git hooks run gitleaks. The tests of the core check that age and the library that encrypts
  the backups read each other's files, and fail without it. The CI installs the versions named in
  [`.github/workflows/ci.yml`](.github/workflows/ci.yml); on macOS, `brew install gitleaks actionlint zizmor age` is
  enough. actionlint also runs shellcheck when it is installed.

## Setup and commands

```sh
pnpm install   # dependencies, and the git hooks
pnpm check     # the checks of the CI
```

| Command                                                  | What it does                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`                                             | Builds, type-checks, lints and tests each package, then checks formatting, dependency rules, secrets and workflows.                               |
| `pnpm format`                                            | Formats every file with Prettier.                                                                                                                 |
| `pnpm -w turbo run test --filter=@pitrus/core`           | Runs one task for one package (and what it depends on).                                                                                           |
| `pnpm e2e`                                               | Builds the server, the interface and the site, then runs their end-to-end tests in Chromium.                                                      |
| `pnpm -w turbo run e2e --filter=@pitrus/web -- keys`     | Runs one suite of the end-to-end tests of the interface, named after its file, or several.                                                        |
| `pnpm --filter @pitrus/site dev`                         | Serves the website with its reload, to write a page or a translation.                                                                             |
| `pnpm --filter @pitrus/engine-postgres test:integration` | Tests the PostgreSQL engine against PostgreSQL 15 to 19 in Docker. Minutes long, outside `pnpm check`; the CI runs it apart.                      |
| `pnpm --filter @pitrus/agent test:integration`           | Tests the agent against PostgreSQL 15 to 19 and Garage in Docker, killed and restarted. Minutes long, outside `pnpm check`; the CI runs it apart. |

From a package folder, add `-w` to run a command at the root of the repository: `pnpm -w check`.

`pnpm check` runs through [Turborepo](https://turborepo.com): a task whose inputs did not change is replayed from
the local cache, so running it again is fast. Its output shows only the tasks that fail. `pnpm check` and
`pnpm -w turbo` start Turborepo through [`scripts/turbo.sh`](scripts/turbo.sh), which turns its telemetry off;
[`turbo.json`](turbo.json) turns off its remote cache and update check. Started this way, Turborepo sends nothing.
Never start it any other way (`npx turbo`, `pnpm exec turbo`, `pnpm turbo` from a package folder): it would send
its telemetry.

`pnpm check`, `pnpm e2e` and `pnpm screenshots` run one at a time on a machine: started in another worktree meanwhile, a
second one says that it waits, then runs. Two at once would take longer, and fail tests on their time limits.
`PITRUS_NO_TURN=1` does not wait.

On a pull request, the CI runs `pnpm check` and the long tests, end to end and integration, of what the change touches,
on PostgreSQL 15 and 19. The summary of the run says which. On `main`, each night and for a release, it runs them all, on
PostgreSQL 15 to 19; to have them all on your branch, start the workflow by hand (Actions, CI, Run workflow). Locally,
the suites of what you change are enough. In the CI, a test that fails runs once more: when it then passes, the summary
names it as unstable, and it is to be repaired (docs/adr/0060).

The end-to-end tests (`apps/web/e2e`) drive the interface in Chromium with a virtual authenticator, in English and in
French, against servers on `localhost`; a journey through each screen runs in the three languages of the interface.
They run apart from `pnpm check`, which stays fast, and in their own job of
the CI. Install Chromium once with `pnpm --filter @pitrus/web exec playwright install chromium`. Their servers take
ports between 4301 and 4393: when another program already listens on one of them, the run stops before it starts
any, naming each port and the program on it.

The integration tests of an adapter run it against the real thing in Docker, apart from `pnpm check` too:
`pnpm --filter @pitrus/storage-s3 test:integration` runs the S3 adapter against [Garage](https://garagehq.deuxfleurs.fr),
an S3-compatible storage. Given `PITRUS_TEST_S3_ENV`, the path of a file of variables kept outside the repository, it
also runs against a real bucket, under a prefix it empties at the end.

Every text of the interface is translated: English in `apps/web/src/i18n/en.ts`, French in `fr.ts` and Spanish in
`es.ts`, in the words and the register of the [glossary](docs/glossary.md). A new text goes into the three files at
once. `pnpm check` fails on a text written in a template, on a key missing in a language, or on a text left in English
that the glossary does not keep.

## Translations

The website (`apps/site`) is published in English, French and Spanish. English is the reference: the pages of
`apps/site/src` and the guides of `docs/guides` are written in English, and each language has their translations under
`apps/site/src/<language>/`, with the texts of the menus in `apps/site/.vitepress/i18n`.

- **Change English, then the translations, in the same commit.** Each translation records the hash of its English
  source, and `pnpm check` fails, naming the files, when a source changed since. Translate the change in each
  language, then record it: `pnpm --filter @pitrus/site translations:mark <translation>...`. Marking a translation you
  did not update defeats the check: a reviewer will ask.
- **Keep what is not prose.** Code blocks, inline code (commands, variables, file names), the targets of links and
  images, components such as `<InterfaceScreen>`, and the anchors of the headings stay exactly as in the source;
  each translated heading ends with the anchor of the English one, `## Installer Pitrus {#install-pitrus}`, so that
  every link to a heading holds in every language. `pnpm check` compares them.
- **Use the words of the glossary** ([`docs/glossary.md`](docs/glossary.md)), which gives each notion in the three
  languages, and name what the person sees: the names of the interface in that language (`apps/web/src/i18n`), the
  English names of the screens in a language the interface does not speak.
- **A new language** joins `LANGUAGES` and, once every page and guide is translated, `PUBLISHED_LANGUAGES` in
  `apps/site/.vitepress/site.ts`, with its texts in `.vitepress/i18n` and its terms in the glossary.

The screenshots of the site are the real screens, taken by `pnpm screenshots` on a scene of their own
(docs/adr/0051): take them again when a screen they show changes, never retouch them.

A dependency is added to the package that uses it, with an exact version: `pnpm --filter @pitrus/core add <name>`.
A version shared by several packages goes in the catalog of [`pnpm-workspace.yaml`](pnpm-workspace.yaml). pnpm refuses
versions published less than three days ago, and install scripts that nobody reviewed.

Adapters are tested against the real thing outside `pnpm check`, which never touches the network: the Dokploy
adapter's live tests (`pnpm --filter @pitrus/platform-dokploy live`) need the access to a Dokploy test instance, which
maintainers keep in an ignored `.env` file, and are never run by the CI.

The [`prototype/`](prototype) folder holds the prototype that validated the architecture. It is a separate project,
outside the workspace and the checks, kept as it was: to run it, use `pnpm install --ignore-workspace` in its folder.

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): description`, in the
imperative mood, with a header of 72 characters at most and no emoji. The type is one of `feat`, `fix`, `docs`,
`refactor`, `perf`, `test`, `build`, `ci`, `chore`, `style` or `revert`; the scope, optional, is usually a package
(`feat(agent): ...`). The release notes are generated from these messages.

The git hooks, installed by `pnpm install`, check formatting and secrets in staged files and the commit message; the
CI checks the same things on every pull request, and its title each time it changes.

### Developer Certificate of Origin

Pitrus uses the [Developer Certificate of Origin](https://developercertificate.org) (DCO) instead of a contributor
license agreement. By signing off a commit, you certify that you wrote it, or otherwise have the right to submit it
under the project's license. Sign off every commit:

```sh
git commit --signoff   # adds "Signed-off-by: Your Name <your email>" from your git configuration
git rebase --signoff main   # signs off every commit of your branch, if you forgot
```

The CI checks that every commit of a pull request, merges aside, has a `Signed-off-by:` line with the email of its
author: a pull request whose commits are not all signed off cannot be merged. The sign-off is your own certification:
add it yourself, once you have reviewed what you submit, never through a tool acting on your behalf.

Robots certify nothing, so they sign nothing off: in a pull request opened by Renovate (the dependencies) or by
release-please (the releases), the commits written by that robot need no sign-off. No other app is exempt: its
commits need a sign-off from the person who answers for them. A commit someone adds to such a pull request needs one.

Contributions are licensed under the [Apache License 2.0](LICENSE), as its section 5 states.

## AI-assisted contributions

AI tools are welcome, under the rules that apply to any contribution:

- **You are the author.** You understand every line you submit, can explain it in review, and have tested it.
- **Say how much an AI wrote**, in the pull request template. It does not change how the pull request is reviewed; it
  tells reviewers where to look closely.
- **Only what you can license.** Do not submit generated content that reproduces code under an incompatible license.
- **Small changes.** A large generated change is split like any other, or declined.
- **A person behind every pull request.** A pull request opened by an agent with nobody answering for it is
  closed, dependency updates aside.
- **People write the conversation.** Issues, reviews and comments are written by you, not pasted from a tool
  unread.
- **Keep secrets out of tools.** Do not send keys, credentials or private data to a service that would keep them.

Coding agents read [AGENTS.md](AGENTS.md): commands, package map, and the rules no tool checks.

## Pull requests

- **One subject per pull request.** A refactor, a dependency update and a feature go in separate pull requests.
- **Small enough to review in one sitting**: aim for 400 changed lines at most, lock file and generated code aside. A
  larger change becomes a series of pull requests that each work on their own; agree on the series in an issue first.
- **Tested.** The core is tested with fake adapters; each adapter against the real thing (PostgreSQL, a Dokploy
  instance). The PostgreSQL engine's tests need Docker, and remove every container they start.
- **Green.** `pnpm check` passes; the CI runs it on every pull request.
- **Decisions recorded.** A change of architecture comes with an architecture decision record in
  [`docs/adr`](docs/adr), as [ADR 0001](docs/adr/0001-record-architecture-decisions.md) describes.

A maintainer reviews every pull request ([`.github/CODEOWNERS`](.github/CODEOWNERS)). Pull requests are squashed when
merged, so their title becomes the commit message and follows the same convention.
