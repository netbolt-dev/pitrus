// After the plan: what a Dokploy member dedicated to Walback can see and do, in
// the free part of Dokploy (section 6: its key needs rights on the databases and
// on Walback's own services only, never on the applications).
//
//   pnpm member invite   invites the member (main key) and prints the link to accept;
//                        accepting sets the member's password, which only a person types
//   pnpm member grant    waits for the member, then gives it the walback-prototype
//                        project without the decoy service, and the right to create and
//                        delete services and to use the API
//   WALBACK_AS=member pnpm member probe
//                        with the member's key: what it sees, reads and is refused
//   pnpm member s3       copies the Dokploy destination's settings into .env
//                        (WALBACK_S3_*), standing for the user typing them in Walback:
//                        the member cannot read Dokploy's destinations
//
// Decoys stand for the user's applications: a compose service in the project that
// the member is not given, and a project of its own. Neither is deployed.

import { DokployClient, DokployError } from "./dokploy/client.js";
import { type Json, field, isRecord, records, sleep } from "./lib/json.js";
import { PROJECT, readEnvironment } from "./lib/prototype.js";
import { OWN_S3_SETTINGS, readDestination } from "./lib/s3.js";
import { loadSettings, saveEnv } from "./lib/settings.js";

const EMAIL = (process.env.WALBACK_MEMBER_EMAIL || "walback-member@example.com").toLowerCase();
const DECOY = "walback-prototype-decoy";
const OTHER_PROJECT = "walback-other";
const OTHER_APP = "other-app";

const { url, apiKey } = loadSettings();
const dokploy = new DokployClient(url.toString(), apiKey);

const projectByName = async (name: string): Promise<Json | undefined> =>
  records(await dokploy.get("/project.all")).find((p) => p.name === name);

async function invite(): Promise<void> {
  const pending = async () =>
    records(await dokploy.get("/organization.allInvitations")).find(
      (i) => String(i.email).toLowerCase() === EMAIL && i.status === "pending",
    );
  let invitation = await pending();
  if (!invitation) {
    await dokploy.post("/organization.inviteMember", { email: EMAIL, role: "member" });
    invitation = await pending();
  }
  if (!invitation) throw new Error("the invitation was not created");
  console.log(`invitation for ${EMAIL}, to open in a private window:`);
  console.log(`${url.origin}/invitation?token=${field(invitation, "id")}`);
}

async function ensureDecoys(environmentId: string): Promise<void> {
  const { details } = await readEnvironment(dokploy);
  if (!records(details.compose).some((c) => c.name === DECOY)) {
    console.log(`creating ${DECOY}, a compose service the member is not given`);
    await dokploy.post("/compose.create", { name: DECOY, appName: DECOY, environmentId, composeType: "docker-compose" });
  }
  let other = await projectByName(OTHER_PROJECT);
  if (!other) {
    console.log(`creating project ${OTHER_PROJECT}, which the member is not given`);
    await dokploy.post("/project.create", { name: OTHER_PROJECT, description: "Walback prototype decoy, safe to delete" });
    other = await projectByName(OTHER_PROJECT);
  }
  const otherEnvironment = field(records(other?.environments)[0], "environmentId");
  const otherDetails = await dokploy.get("/environment.one", { environmentId: otherEnvironment });
  if (!records(isRecord(otherDetails) ? otherDetails.compose : []).some((c) => c.name === OTHER_APP)) {
    await dokploy.post("/compose.create", {
      name: OTHER_APP,
      appName: "walback-other-app",
      environmentId: otherEnvironment,
      composeType: "docker-compose",
    });
  }
}

async function grant(): Promise<void> {
  const { environmentId } = await readEnvironment(dokploy);
  await ensureDecoys(environmentId);
  const { details } = await readEnvironment(dokploy);
  const project = await projectByName(PROJECT);
  const services = [
    ...records(details.postgres).map((p) => field(p, "postgresId")),
    ...records(details.compose)
      .filter((c) => c.name !== DECOY)
      .map((c) => field(c, "composeId")),
  ];

  console.log(`waiting for ${EMAIL} to accept the invitation`);
  let member: Json | undefined;
  for (let waited = 0; !member; waited += 5_000) {
    if (waited > 10_800_000) throw new Error("no member after 3 hours");
    member = records(await dokploy.get("/user.all")).find(
      (m) => isRecord(m.user) && String(m.user.email).toLowerCase() === EMAIL,
    );
    if (!member) await sleep(5_000);
  }
  await dokploy.post("/user.assignPermissions", {
    id: field(member, "userId"),
    accessedProjects: [field(project, "projectId")],
    accessedEnvironments: [environmentId],
    accessedServices: services,
    accessedGitProviders: [],
    accessedServers: [],
    canCreateProjects: false,
    canCreateServices: true,
    canDeleteProjects: false,
    canDeleteServices: true,
    canAccessToDocker: false,
    canAccessToTraefikFiles: false,
    canAccessToAPI: true,
    canAccessToSSHKeys: false,
    canAccessToGitProviders: false,
    canDeleteEnvironments: false,
    canCreateEnvironments: false,
  });
  console.log(`${EMAIL}: project ${PROJECT} given, with ${services.length} of its services (not ${DECOY});`);
  console.log("may create and delete services and use the API; no Docker, projects, environments or SSH keys.");
  const other = await projectByName(OTHER_PROJECT);
  const otherDetails = await dokploy.get("/environment.one", {
    environmentId: field(records(other?.environments)[0], "environmentId"),
  });
  const decoyId = field(records(details.compose).find((c) => c.name === DECOY), "composeId");
  const otherId = field(records(isRecord(otherDetails) ? otherDetails.compose : [])[0], "composeId");
  console.log(`\nNext: WALBACK_AS=member DECOY_COMPOSE_ID=${decoyId} OTHER_COMPOSE_ID=${otherId} pnpm member probe`);
}

// Runs one call and says whether it was allowed, never printing what it returned.
async function attempt(label: string, call: () => Promise<unknown>): Promise<unknown> {
  try {
    const result = await call();
    console.log(`  allowed  ${label}`);
    return result;
  } catch (error) {
    const reason = error instanceof DokployError ? `${error.status} ${error.message.slice(0, 90)}` : String(error);
    console.log(`  refused  ${label}: ${reason}`);
    return undefined;
  }
}

async function probe(): Promise<void> {
  if (process.env.WALBACK_AS !== "member") throw new Error("run the probe with WALBACK_AS=member");
  console.log("What the member sees:");
  const projects = records(await dokploy.get("/project.all"));
  for (const project of projects) {
    for (const environment of records(project.environments)) {
      const names = ["postgres", "compose", "applications", "mysql", "mariadb", "mongo", "redis"].flatMap((kind) =>
        records(environment[kind]).map((s) => `${String(s.name)} (${kind})`),
      );
      console.log(`  project ${String(project.name)}: ${names.join(", ") || "no service"}`);
    }
  }

  console.log("\nWhat it reads:");
  const source18 = projects
    .flatMap((p) => records(p.environments))
    .flatMap((e) => records(e.postgres))
    .find((p) => p.name === "source-18");
  if (source18) {
    const one = await attempt("postgres.one source-18", () =>
      dokploy.get("/postgres.one", { postgresId: field(source18, "postgresId") }),
    );
    console.log(`           database password ${isRecord(one) && one.databasePassword ? "returned" : "not returned"}`);
    await attempt("postgres.readLogs source-18", () =>
      dokploy.get("/postgres.readLogs", { postgresId: field(source18, "postgresId"), tail: 5 }),
    );
  }
  const destinations = await attempt("destination.all", () => dokploy.get("/destination.all"));
  const first = records(destinations)[0];
  if (first) {
    const one = await attempt("destination.one", () =>
      dokploy.get("/destination.one", { destinationId: field(first, "destinationId") }),
    );
    console.log(`           S3 keys ${isRecord(one) && one.secretAccessKey ? "returned" : "not returned"}`);
  }
  await attempt("user.getPermissions", () => dokploy.get("/user.getPermissions"));

  // The decoys' ids come from the main key (`pnpm member grant` prints them): a
  // member could learn an id elsewhere, and must still be refused.
  console.log("\nWhat it must not reach:");
  for (const [label, composeId] of [
    [DECOY, process.env.DECOY_COMPOSE_ID],
    [OTHER_APP, process.env.OTHER_COMPOSE_ID],
  ]) {
    if (composeId) await attempt(`compose.one ${label}`, () => dokploy.get("/compose.one", { composeId }));
  }
  await attempt(`docker.getContainersByAppNameMatch ${DECOY}`, () =>
    dokploy.get("/docker.getContainersByAppNameMatch", { appName: DECOY, appType: "docker-compose" }),
  );
  await attempt("server.all", () => dokploy.get("/server.all"));
  await attempt("sshKey.all", () => dokploy.get("/sshKey.all"));
  await attempt("project.create", async () => {
    await dokploy.post("/project.create", { name: "walback-member-made", description: "should be refused" });
  });

  // The decoys are not deployed and stand for the user's applications: changing
  // or deleting one must be refused, though the member may delete services.
  console.log("\nWhat it must not change:");
  for (const [label, composeId] of [
    [DECOY, process.env.DECOY_COMPOSE_ID],
    [OTHER_APP, process.env.OTHER_COMPOSE_ID],
  ]) {
    if (!composeId) continue;
    await attempt(`compose.update ${label}`, () =>
      dokploy.post("/compose.update", { composeId, description: "changed by the member" }),
    );
    await attempt(`compose.deploy ${label}`, () => dokploy.post("/compose.deploy", { composeId }));
    await attempt(`compose.delete ${label}`, () =>
      dokploy.post("/compose.delete", { composeId, deleteVolumes: false }),
    );
  }
}

// Copies the destination's settings into .env without printing them.
async function s3(): Promise<void> {
  if (process.env.WALBACK_AS === "member") throw new Error("s3 reads Dokploy's destination: run it with the main key");
  if (process.env.WALBACK_S3_ACCESS_KEY) {
    console.log("WALBACK_S3_* already in .env: nothing to copy");
    return;
  }
  const destination = await readDestination(dokploy, true);
  if (!destination) throw new Error("no S3 destination in Dokploy");
  for (const [name, key] of Object.entries(OWN_S3_SETTINGS)) {
    const value = destination[key];
    saveEnv(`WALBACK_S3_${name}`, Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : "");
  }
  console.log(`saved in .env: ${Object.keys(OWN_S3_SETTINGS).map((n) => `WALBACK_S3_${n}`).join(", ")}`);
}

const commands: Record<string, () => Promise<void>> = { invite, grant, probe, s3 };
const run = commands[process.argv[2] ?? ""];
if (!run) {
  console.error("Usage: pnpm member invite | grant | probe | s3 (probe with WALBACK_AS=member)");
  process.exit(1);
}
await run();
