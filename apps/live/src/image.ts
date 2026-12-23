// Builds an image on the test Dokploy, without a registry (docs/adr/0019-agent-image.md):
// an application of the test project, with no replica, is given the archive of a commit as a "drop" deployment, and
// Dokploy builds its Dockerfile on the server, for the server's architecture. The image is the application's
// `appName`, which compose services on that server use as their `image`.
//
// Each commit has its own application, `<recipe>-<12 characters of the commit>`, so that two builds of different
// commits never meet, and trials at once take the same image: the build of a commit is reused while it is recent, and
// the trials of the machine build a commit one at a time (src/run-lock.ts). `clean` deletes the applications of older
// builds (`pruneBuilds`).

import { withFolderLock } from "@pitrus/platform-dokploy";

import type { TestAccess, LiveClient } from "./access.js";
import { archiveCommit, type SourceArchive } from "./archive.js";
import { type Json, record, records, text, waitFor } from "./dokploy.js";
import { creationLockFolder, imagesInUse, noteRunImage, oneAtATime } from "./run-lock.js";
import { requireLiveServer } from "./server.js";

/** How to build one image. */
export interface ImageRecipe {
  /** The start of the names of the applications that build it, one per commit, in the test project. */
  readonly application: string;
  /**
   * The remote server it is built on, for the services of that server: an image lives in the Docker that built it.
   * The panel's own without one.
   */
  readonly serverId?: string;
  /** The Dockerfile, from the root of the repository. */
  readonly dockerfile: string;
  /** The paths of the repository the build needs, and the archive holds. */
  readonly paths: readonly string[];
  /**
   * Build arguments besides the commit, which a recent build is reused only with (`NAME=value`, one per line): the
   * interface's image takes the agent's image it installs.
   */
  readonly buildArgs?: readonly string[];
}

/** The agent's image: also the image of the jobs that run on the agent's side. */
export const AGENT_IMAGE: ImageRecipe = {
  application: "shared-agent-image",
  dockerfile: "apps/agent/Dockerfile",
  paths: [
    "LICENSE",
    "NOTICE",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
    "packages",
    "apps/agent",
  ],
};

/**
 * The interface's image (apps/server/Dockerfile, docs/adr/0038), which the catalog template runs: the agents it
 * installs run the agent's image given, built from the same commit on the same server.
 */
export function serverImage(agentImage: string): ImageRecipe {
  return {
    application: "shared-server-image",
    dockerfile: "apps/server/Dockerfile",
    paths: [
      "LICENSE",
      "NOTICE",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "packages",
      "apps/server",
      "apps/web",
      "apps/site/.vitepress/site.ts",
      "docs/logo",
    ],
    buildArgs: [`PITRUS_AGENT_IMAGE=${agentImage}`],
  };
}

/**
 * A recipe built on a remote server, by applications of their own (`<application>-remote-<commit>`), never taken for
 * those of the panel's server. Dokploy builds an application on its server (`buildServerId || serverId`).
 */
export function onRemoteServer(recipe: ImageRecipe, serverId: string): ImageRecipe {
  return { ...remoteBuilds(recipe), serverId };
}

/** The applications that build a recipe on a remote server, whichever it is: for `clean`, which prunes them too. */
export function remoteBuilds(recipe: ImageRecipe): ImageRecipe {
  return {
    application: `${recipe.application}-remote`,
    dockerfile: recipe.dockerfile,
    paths: recipe.paths,
    ...(recipe.buildArgs === undefined ? {} : { buildArgs: recipe.buildArgs }),
  };
}

/** The build arguments of a recipe's build of a commit, as the application keeps them. */
export const buildArgsOf = (recipe: ImageRecipe, revision: string): string =>
  [`PITRUS_REVISION=${revision}`, ...(recipe.buildArgs ?? [])].join("\n");

/** An image built on the server. */
export interface BuiltImage {
  /** The reference compose services give as their `image`, on the server that built it. */
  readonly image: string;
  /** The commit it was built from. */
  readonly revision: string;
  /** Whether the working tree had changes the image does not hold. */
  readonly uncommittedChanges: boolean;
  /** How long the build took on the server, in seconds; 0 when an earlier build of the commit was reused. */
  readonly buildSeconds: number;
  /** Whether an earlier build of the commit was reused. */
  readonly reused: boolean;
}

/** How long the application of a build stays after its last build, unless it is the current commit's. */
const KEPT_BUILD_MS = 2 * 3_600_000;

/** The application that builds a recipe from a commit. */
export const buildApplication = (recipe: ImageRecipe, revision: string): string =>
  `${recipe.application}-${revision.slice(0, 12)}`;

/** Whether a name is that of an application building a recipe from a commit. */
export const isBuildApplication = (recipe: ImageRecipe, name: string): boolean =>
  new RegExp(`^${recipe.application}-[0-9a-f]{12}$`, "u").test(name);

/** How long a build of a commit is reused, from PITRUS_LIVE_IMAGE_REUSE_MINUTES: 0 builds again each time. */
export function reuseMinutes(environment: Readonly<Record<string, string | undefined>> = process.env): number {
  const text = environment.PITRUS_LIVE_IMAGE_REUSE_MINUTES ?? "120";
  const minutes = Number(text);
  if (!/^\d+$/u.test(text) || minutes > 1440) {
    throw new Error("PITRUS_LIVE_IMAGE_REUSE_MINUTES is a whole number of minutes, a day at most.");
  }
  return minutes;
}

/**
 * Whether a build is reused: the newest deployment of its application is done, and recent enough. Dokploy's daily
 * cleanup of Docker, when the server has it, removes the images no container uses: an old build may be gone, while a
 * new one of the same commit takes seconds from the server's cache.
 */
export function reusable(newest: Json | undefined, now: Date, minutes: number): boolean {
  if (newest?.status !== "done") return false;
  const created = Date.parse(String(newest.createdAt));
  return Number.isFinite(created) && now.getTime() - created < minutes * 60_000;
}

/** The application of a commit in the environment, created with the member's key if it is missing. */
async function ensureApplication(
  client: LiveClient,
  environmentId: string,
  recipe: ImageRecipe,
  revision: string,
): Promise<Json> {
  const name = buildApplication(recipe, revision);
  requireLiveServer(recipe.serverId, `The build of the image ${name}`);
  const environment = record(await client.get("environment.one", { environmentId }), "environment");
  const found =
    records(environment.applications).find((item) => item.name === name) ??
    (await oneAtATime(async () => {
      const created = record(
        await client.post("application.create", {
          name,
          // Dokploy appends six random characters; without a name of its own, it would make one up.
          appName: name,
          environmentId,
          ...(recipe.serverId === undefined ? {} : { serverId: recipe.serverId }),
          description: `Builds a development image of Pitrus from commit ${revision}; no replica runs`,
        }),
        "application",
      );
      await client.get("application.one", { applicationId: text(created, "applicationId") });
      return created;
    }));
  const applicationId = text(found, "applicationId");
  const application = record(await client.get("application.one", { applicationId }), "application");
  const serverId = typeof application.serverId === "string" ? application.serverId : undefined;
  if (serverId !== recipe.serverId) {
    // Its image would be on another server than the services that run it. Its name holds the commit, not the server,
    // and `clean` keeps the current commit's: only deleting it lets a run build on this server.
    throw new Error(
      `The application ${name} builds on another server than this run's: delete it in Dokploy, then run again.`,
    );
  }
  await client.post("application.saveBuildType", {
    applicationId,
    buildType: "dockerfile",
    dockerfile: recipe.dockerfile,
    dockerContextPath: ".",
    dockerBuildStage: null,
    herokuVersion: null,
    railpackVersion: null,
  });
  return record(await client.get("application.one", { applicationId }), "application");
}

/** Sends the archive as a drop deployment: a form, through tRPC, since the route takes no JSON. */
async function dropArchive(access: TestAccess, applicationId: string, archive: SourceArchive): Promise<void> {
  const form = new FormData();
  form.set("applicationId", applicationId);
  form.set("zip", new Blob([archive.zip], { type: "application/zip" }), "source.zip");
  let response: Response;
  try {
    response = await fetch(`${access.url.replace(/\/+$/u, "")}/api/trpc/application.dropDeployment`, {
      method: "POST",
      headers: { "x-api-key": access.member.reveal() },
      body: form,
      signal: AbortSignal.timeout(300_000),
    });
  } catch (error) {
    // eslint-disable-next-line preserve-caught-error -- the cause may name the panel's address: only its kind is kept.
    throw new Error(`Dokploy application.dropDeployment: no answer (${error instanceof Error ? error.name : "Error"})`);
  }
  if (!response.ok) {
    const body = (await response.text()).slice(0, 200);
    throw new Error(`Dokploy application.dropDeployment: ${String(response.status)} ${body}`);
  }
}

/** The deployments of an application, the newest first. */
async function deployments(client: LiveClient, applicationId: string): Promise<Json[]> {
  return records(await client.get("deployment.all", { applicationId })).sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)),
  );
}

/**
 * Builds the image of a recipe from a commit, on the test Dokploy, with the member's key, and gives its name; reuses a
 * recent build of the same commit (`reusable`). The application keeps no replica: Dokploy builds the image, then
 * deploys a service of none. A failed build fails with the end of Dokploy's build log, which holds no secret: the
 * application has no environment. The trials of the machine build a commit one at a time; different commits at once.
 */
export async function buildImage(
  access: TestAccess,
  client: LiveClient,
  environmentId: string,
  recipe: ImageRecipe,
  commit = "HEAD",
): Promise<BuiltImage> {
  const archive = archiveCommit(recipe.paths, commit);
  const name = buildApplication(recipe, archive.revision);
  const built = await withFolderLock(
    creationLockFolder(),
    `image-${archive.revision.slice(0, 12)}`,
    async (): Promise<BuiltImage> => {
      // Noted under the lock of the commit's image, which `clean` takes to delete it: it keeps the image of a run.
      noteRunImage(archive.revision);
      const application = await ensureApplication(client, environmentId, recipe, archive.revision);
      const applicationId = text(application, "applicationId");
      const image = `${text(application, "appName")}:latest`;
      const before = await deployments(client, applicationId);
      const buildArgs = buildArgsOf(recipe, archive.revision);
      // A build with other arguments, such as another agent's image, is not this recipe's.
      if (application.buildArgs === buildArgs && reusable(before[0], new Date(), reuseMinutes())) {
        return {
          image,
          revision: archive.revision,
          uncommittedChanges: archive.uncommittedChanges,
          buildSeconds: 0,
          reused: true,
        };
      }
      await client.post("application.update", {
        applicationId,
        replicas: 0,
        createEnvFile: false,
        env: "",
        buildArgs,
      });
      const known = new Set(before.map((item) => text(item, "deploymentId")));
      const started = Date.now();
      await dropArchive(access, applicationId, archive);
      const deployment = await waitFor(
        `the build of ${name}`,
        async () => {
          const latest = (await deployments(client, applicationId)).find(
            (item) => !known.has(text(item, "deploymentId")),
          );
          return latest !== undefined && (latest.status === "done" || latest.status === "error") ? latest : undefined;
        },
        { timeoutMs: 1_800_000, everyMs: 5_000 },
      );
      if (deployment.status !== "done") {
        const logs = await client.get("deployment.readLogs", {
          deploymentId: text(deployment, "deploymentId"),
          tail: 60,
        });
        throw new Error(`The image of ${name} did not build:\n${typeof logs === "string" ? logs : ""}`);
      }
      return {
        image,
        revision: archive.revision,
        uncommittedChanges: archive.uncommittedChanges,
        buildSeconds: Math.round((Date.now() - started) / 1000),
        reused: false,
      };
    },
    { timeoutMs: 1_800_000, pollMs: 2_000 },
  );
  return built;
}

/**
 * The applications of a recipe's builds to delete: all but the current commit's (`keep`) and those of the commits that
 * runs going on use (`inUse`, the names of their applications), those built in the last two hours, and those
 * building. A reuse deploys nothing: the age of a build says nothing of the runs that use it.
 */
export function buildsToPrune(
  builds: readonly { readonly name: string; readonly newest: Json | undefined }[],
  keep: string,
  now: Date,
  inUse: ReadonlySet<string> = new Set(),
): string[] {
  const time = (newest: Json | undefined): number =>
    typeof newest?.createdAt === "string" ? Date.parse(newest.createdAt) || 0 : 0;
  return builds
    .filter(
      (build) =>
        build.name !== keep &&
        !inUse.has(build.name) &&
        (build.newest === undefined || build.newest.status === "done" || build.newest.status === "error") &&
        now.getTime() - time(build.newest) > KEPT_BUILD_MS,
    )
    .map((build) => build.name);
}

/**
 * Deletes the applications of a recipe's older builds (`buildsToPrune`), with the member's key, and gives their
 * names. `clean` runs it; a build never deletes another's application, which a trial beside it may be using.
 */
export async function pruneBuilds(
  client: LiveClient,
  environmentId: string,
  recipe: ImageRecipe,
  currentRevision: string,
): Promise<string[]> {
  const environment = record(await client.get("environment.one", { environmentId }), "environment");
  const applications = records(environment.applications).filter((item) =>
    isBuildApplication(recipe, String(item.name)),
  );
  const builds = [];
  for (const application of applications) {
    const newest = (await deployments(client, text(application, "applicationId")))[0];
    builds.push({ name: text(application, "name"), id: text(application, "applicationId"), newest });
  }
  const used = (): Set<string> => new Set([...imagesInUse()].map((revision) => buildApplication(recipe, revision)));
  const deleted: string[] = [];
  for (const name of buildsToPrune(builds, buildApplication(recipe, currentRevision), new Date(), used())) {
    const build = builds.find((item) => item.name === name);
    if (build === undefined) continue;
    // Under the lock of that commit's image, which a run takes to reuse it and note it: looked at again there.
    const gone = await withFolderLock(
      creationLockFolder(),
      `image-${name.slice(-12)}`,
      async () => {
        if (used().has(name)) return false;
        await oneAtATime(() => client.post("application.delete", { applicationId: build.id }, 600_000));
        return true;
      },
      { timeoutMs: 1_800_000, pollMs: 2_000 },
    );
    if (gone) deleted.push(name);
  }
  return deleted;
}
