// The tools that run on the test Dokploy (docs/adr/0019), with the access of the .env
// file of the main checkout. Never in `pnpm check` nor in the CI: they take minutes and change the test Dokploy. Each
// builds the packages it runs first (`build:packages`).
//   pnpm --filter @pitrus/live image:agent   builds the agent's image on the test Dokploy and prints its name
//   pnpm --filter @pitrus/live bench:agent   measures the encryption on the server, in a job on that image
//   pnpm --filter @pitrus/live capacity      reads the server's processors, memory and disk, and how many trials it takes
//   pnpm --filter @pitrus/live receiver      deploys the receiver of heartbeats and alerts, and sends it one
//   pnpm --filter @pitrus/live databases     creates test databases of the owner's and gives them to the member
//   pnpm --filter @pitrus/live agent         the agent with five databases through restarts (the end criterion of S10)
//   pnpm --filter @pitrus/live reboot        the same through a restart of the whole server, which a person makes
//   pnpm --filter @pitrus/live monitoring    each failure alerted, and nothing while all goes well (the end criterion
//                                            of S20, with PITRUS_LIVE_PREFIX=s20-)
//   pnpm --filter @pitrus/live restore       restores five versions with apps/restore-cli (the end criterion of S11)
//   pnpm --filter @pitrus/live large-database creates and generates the large database shared between steps
//   pnpm --filter @pitrus/live copy-back     copies back into the large database twice, measuring (the end of S12)
//   pnpm --filter @pitrus/live s16           installs an agent, protects a database and deactivates it through the
//                                            interface, in the three access modes (the end criterion of S16)
//   pnpm --filter @pitrus/live s13           activates, backs up, restores to a minute and discards a database on
//                                            the remote server PITRUS_LIVE_SERVER names (the end criterion of S13)
//   pnpm --filter @pitrus/live clean         puts away what earlier runs of the step left, and older image builders
//   pnpm --filter @pitrus/live s17           restores a database to a minute and discards it through the interface, in
//                                            the three access modes (the end criterion of S17)
//   pnpm --filter @pitrus/live s22           installs Pitrus from its catalog template, protects a database and
//                                            restores it through the interface Dokploy serves (the end criterion of S22)
//   pnpm --filter @pitrus/live journeys      the user journeys from end to end, on Pitrus installed from its template,
//                                            for the five versions; the large database alone when named (S23)
//   pnpm --filter @pitrus/live update-agent  updates the published agent from the interface, goes back, and restores
//                                            through the updates (docs/adr/0059)
// PITRUS_LIVE_PREFIX names the run (`s10-` by default): a step's prefix, or a lane's (`s27a-`, `s27b-`), so that
// several runs of a step go at once (src/step.ts). Around each run, the global setup holds the run's prefix, checks
// what the run needs before it deploys anything, and afterwards deletes what the run created, empties its folder of
// the bucket, and fails if anything of it is left (live/global-setup.ts). PITRUS_LIVE_ONLY plays some phases of a
// trial alone (src/phases.ts); PITRUS_LIVE_IMAGE_REUSE_MINUTES says how long a build of a commit is reused. The
// trials of the agent answer their SQL through one service that stays for the trial (src/sql-runner.ts), and fall
// back to a job per query when it does not answer; PITRUS_LIVE_SQL_RUNNER=off keeps to the jobs.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["live/**/*.live.ts"],
    globalSetup: ["live/global-setup.ts"],
    // The failures printed name neither the test Dokploy, nor the bucket, nor a key (src/masking.ts).
    setupFiles: ["live/mask-failures.ts"],
    fileParallelism: false,
    reporters: ["verbose"],
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
  },
});
