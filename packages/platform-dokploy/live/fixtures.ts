// What the live tests prepare on the test Dokploy with the owner's key, standing for the user: a running database
// Pitrus did not create, and a database that carries a Pitrus name without its mark. Also the tasks the contract
// needs from the engine, for the official PostgreSQL image, and a fetch that records the routes the adapter calls.

import { randomBytes } from "node:crypto";

import { dokployFetch, type Fetch } from "../src/client.js";
import { record, text } from "../src/json.js";
import {
  grantMember,
  rightsLock,
  liveServer,
  memberClient,
  ownerClient,
  PITRUS_PREFIX,
  requireLiveServer,
  STEP_PREFIX,
  STEP_WORD,
  type TestAccess,
  type TestClient,
  wipeAndRemove,
} from "./test-dokploy.js";

/** The image of the fixtures, Dokploy's default for a new PostgreSQL database since v0.26. */
export const DATABASE_IMAGE = "postgres:18";

/** An image that runs a POSIX shell, for the tasks and the agent of the checks. */
export const SHELL_IMAGE = "busybox:1.37";
/** Another one, as the agent of another version. */
export const OTHER_SHELL_IMAGE = "busybox:1.36";

export const EXISTING_NAME = `${STEP_PREFIX}existing`;
export const FOREIGN_NAME = `${PITRUS_PREFIX}-foreign`;

/** A word unique to a run, which starts with the step's prefix. */
export function uniqueWord(): string {
  return `${STEP_WORD}${randomBytes(4).toString("hex")}`;
}

export interface Fixtures {
  readonly existingId: string;
  readonly foreignId: string;
  /** The remote server of the fixtures (`PITRUS_LIVE_SERVER`), the panel's own without one. */
  readonly serverId: string | undefined;
}

function password(): string {
  return randomBytes(18)
    .toString("base64url")
    .replace(/[^A-Za-z0-9]/gu, "x");
}

export async function createPostgres(
  owner: TestClient,
  environmentId: string,
  name: string,
  serverId?: string,
): Promise<string> {
  requireLiveServer(serverId, `The database ${name}`);
  const created = record(
    await owner.post("postgres.create", {
      ...(serverId === undefined ? {} : { serverId }),
      name,
      appName: name,
      databaseName: "app",
      databaseUser: "app",
      databasePassword: password(),
      dockerImage: DATABASE_IMAGE,
      environmentId,
      description: "Pitrus S08 live tests, deleted by them",
    }),
    "database",
  );
  return text(created, "postgresId");
}

/**
 * The settings of the running fixture beyond its start-up arguments, which a restored database copies (architecture,
 * section 4.5): variables, a memory limit, and a Swarm setting.
 */
export const EXISTING_SETTINGS = {
  env: "PITRUS_FIXTURE=on\nTZ=UTC",
  memoryLimit: "1073741824",
  stopGracePeriodSwarm: 20_000_000_000,
} as const;

/**
 * Running settings of the fixture that openapi.json does not describe (`UndescribedInputs`), which a copy takes all
 * the same: a shared memory larger than Docker's default, and a log driver with options.
 */
export const EXISTING_UNDESCRIBED_SETTINGS = {
  shmSize: "134217728",
  logDriverSwarm: { Name: "json-file", Options: { "max-size": "10m" } },
} as const;

/** Creates the fixtures, deploys the running one with its settings, and gives both to the member. */
export async function createFixtures(access: TestAccess, environmentId: string): Promise<Fixtures> {
  const owner = ownerClient(access);
  const member = memberClient(access);
  const serverId = await liveServer(owner, member);
  const existingId = await createPostgres(owner, environmentId, EXISTING_NAME, serverId);
  const foreignId = await createPostgres(owner, environmentId, FOREIGN_NAME, serverId);
  await owner.post("postgres.update", { postgresId: existingId, ...EXISTING_SETTINGS });
  await owner.post("postgres.update", { postgresId: existingId, ...EXISTING_UNDESCRIBED_SETTINGS });
  await grantMember(owner, member, { services: [existingId, foreignId] }, rightsLock(access.url));
  await owner.post("postgres.deploy", { postgresId: existingId }, 600_000);
  return { existingId, foreignId, serverId };
}

/** Deletes the fixtures, their data volumes emptied first. */
export async function deleteFixtures(access: TestAccess, fixtures: Fixtures): Promise<void> {
  const owner = ownerClient(access);
  for (const postgresId of [fixtures.existingId, fixtures.foreignId]) {
    await wipeAndRemove(owner, postgresId);
  }
}

/** A fetch that records the route of every call, such as `postgres.one`. */
export function recordingFetch(routes: Set<string>): Fetch {
  return (url, init) => {
    const route = /\/api\/([^/?]+)/u.exec(url.pathname)?.[1];
    if (route !== undefined) routes.add(route);
    return dokployFetch(url, init);
  };
}
