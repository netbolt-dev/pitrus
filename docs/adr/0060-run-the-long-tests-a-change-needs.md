# 0060. Run the long tests a change needs, on a machine that is not overloaded

- Status: accepted
- Date: 2026-12-27

## Context

The checks failed too often for reasons that had nothing to do with the change they checked. Between 2026-12-23 and
2026-12-27, the CI was red 17 times: 6 times for a missing sign-off, 4 on the release pull request without running a
job, 6 on tests that failed at random or for want of disk, and once on a defect a test found. Since 2026-12-20, nine
series of commits had each repaired the tests that had just failed.

What the failures had in common, as measured on 2026-12-27:

- **The checks overload the machine.** Turborepo runs ten tasks at once, and Vitest one test file per processor but one
  in each: up to 29 processes working at once, and a load of 42, on the eight processors of the maintainer's machine,
  for one `pnpm check`. Several sessions work there at once, each in its own worktree.
- **The tests suppose a quiet machine.** Nearly all had the 5 s of Vitest to end, and some waited for a fixed time
  instead of what they expect.
- **One failure in a thousand tests fails the whole run**: nothing ran twice.
- **Each pull request ran everything**, a change of the documentation included: 15 to 23 minutes, of which the
  end-to-end tests took 16 on one runner, and the integration tests ran on the five versions of PostgreSQL.

The number of the tests is not the cause: Dokploy has as many, and Immich, CloudNativePG and Coolify more. Immich runs
those of the parts a pull request touches, and gives an end-to-end test two more tries. CloudNativePG keeps its whole
suite, hours long, for the night and for a request. Coolify shares its tests on PostgreSQL over three runners.

## Decision

**The long tests follow the change.** On a pull request, the job `Tests this change needs` of `ci.yml` reads the files
it changes and says which long tests run (`apps/live/src/tests-needed.ts`):

| What changed                                                            | The long tests that run                     |
| ----------------------------------------------------------------------- | ------------------------------------------- |
| Documentation, development tools, unit tests, the other workflows       | None                                        |
| The website, the guides, the logo                                       | End to end, the website                     |
| The interface, the server, or a package the server is built on          | End to end, the interface                   |
| The PostgreSQL engine, the S3 adapter, the agent, or what they build on | Their integration tests                     |
| The lock file, the scripts, a configuration of all, an unforeseen file  | All of them                                 |
| `ci.yml`, or the choice itself                                          | All of them, on every version of PostgreSQL |

A package is touched when one it is built on is, read from the `package.json` files. `pnpm check` always runs, whole.

**A pull request tests PostgreSQL 15 and 19**, the oldest and the newest; the five versions and the images of the
extensions run for a change of these tests themselves. The failures the agent alerts on, a test of ten minutes, run
for a change of the agent. `main` runs everything at each commit, and so do each night, the pull request of a release
and a run started by hand on a branch.

**A version is published once its CI passed.** `release.yml` waits for the CI of the commit it publishes, every long
test on every version of PostgreSQL, before it builds an image.

**The end-to-end tests of the interface are shared over three runners**, those of the website have their own.
`apps/web/e2e/run.ts` runs the suites or the projects it is given, and starts their servers alone.

**In the CI, a test that fails runs once more.** When it then passes, the run passes, and its summary names the test as
unstable. Vitest and the tests of the website run the test again; those of the interface follow one another on one
server, so that their whole project runs again, on a new one. On a developer's machine, nothing runs twice: a failure
shows at once.

**The checks leave room to the machine.** `pnpm check` runs half as many tasks as the machine has processors, and two
test files in each. Nothing cached, it then took 85 s instead of 99 s, one run each, with up to 7 processes working at
once instead of 29. Every unit test has 30 s, in the one place that sets the limits (`vitest.shared.ts`). On a machine,
`pnpm check`, `pnpm e2e` and `pnpm screenshots` take their turn: a second one, from any worktree, waits for the first to
end (`scripts/turn.sh`).

**No new test waits for a fixed time.** ESLint refuses it (`local/no-fixed-wait`), unless a comment gives the reason.
The waits written before are counted in the `eslint-suppressions.json` of each package, whose counts only go down.

## Consequences

- What a pull request does not run, `main` runs right after the merge: a defect of PostgreSQL 16, 17 or 18 alone, or of
  an extension, shows there, and not before. No version is published from it.
- A race of the product itself can pass as an unstable test, as the one of the protect page would have
  ([#19](https://github.com/netbolt-dev/pitrus/pull/19)). The unstable tests of a summary are read and repaired, not
  left to pile up: a retry hides a failure from the run, not from the people.
- A new package, or a new long test, joins `tests-needed.ts`; until it does, a file of no known package runs
  everything, and a package's own files follow the graph of the workspace.
- The choice is shown in the summary of each run. When it is wrong for a change, the whole CI runs by hand on the branch
  (Actions, CI, Run workflow).
- A session that waits for its turn says so, and which worktree it waits for. `PITRUS_NO_TURN=1` does not wait.
- The commits are signed off before the pull request opens: a session asks for it, since it never signs.
- An image of a version comes out later, by the time its CI takes.

## Alternatives considered

- **Repairing the unstable tests one by one**, as before: each repair was right, and the next failure came from
  another. It goes on, from the list the summaries give, without stopping a pull request.
- **Fewer tests**: their number is that of comparable projects, and each release leans on them. What costs is running
  them where they say nothing.
- **Turborepo's `--affected`**: it knows the packages, not the files outside them that the site shows, and it needs the
  dependencies installed before the choice. The graph is read in a few lines without them.
- **Playwright's retries for the interface**: the tests of a suite share one server and one tool data. Run again on
  it, a first visit finds an account.
- **A server of its own for each end-to-end test**: it would make them independent and longer, for journeys that are
  meant to follow one another.
- **More runners for each pull request**: the time then lies in the longest test, not in their sum.
