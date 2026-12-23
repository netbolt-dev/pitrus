// Runs once around the tools (S27). Before: takes the run's word (src/run-lock.ts), which refuses a
// second run of the same prefix and a step's own run beside one of its lanes; checks what the run needs before it
// deploys anything (src/preflight.ts); shows the inventory of the test Dokploy. Afterwards, even after a failure:
// deletes with the owner's key every service of the test project that belongs to the run (`ofTheStep`: its prefix,
// PITRUS_LIVE_PREFIX, `s10-` by default, or a name the core derives for an owner of the run, such as
// `pitrus-agent-s10-agent`; `ofTheOwners`: a name Pitrus derives for an owner a trial wrote down), each compose service
// once its containers are gone, databases with their data volume emptied first; takes back from the member the
// services that no longer exist, keeping another run's, and checks that it still sees the test project and the
// prototype's; empties the run's folder of the bucket and fails if an object is left; then lists the test project
// again and fails if a service of the run is left. Each of those steps is tried even after another failed, and the
// run then fails naming each that did.
// Only what the run created counts: other runs go on beside it. The inventory of the whole test Dokploy is shown
// before and after, its changes named, without failing the run. Services named `shared-` are shared between runs
// (the image builders): they stay.
import { memberClient, ownerClient, readTestAccess, TEST_PROJECT } from "../src/access.js";
import { bucketStorage, emptyStorage, stepBucketPrefix } from "../src/bucket.js";
import { composeService, deleteCompose } from "../src/compose.js";
import { memberProjects, memberServices, settleMemberServices, wipeAndRemove } from "../src/databases.js";
import { changes, inventory, type Json, servicesOf, testEnvironment, text } from "../src/dokploy.js";
import { forgetOwners, ofTheOwners, ownersFile, readOwners } from "../src/owners.js";
import { preflight, PROTOTYPE_PROJECT } from "../src/preflight.js";
import { holdRun, oneAtATime } from "../src/run-lock.js";
import { laneOf, ofTheStep, stepPrefix, stepWord } from "../src/step.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";

function show(title: string, lines: readonly string[]): void {
  console.log(`\n${title}:\n${lines.map((line) => `  ${line}`).join("\n")}`);
}

/** The owners written down by the run, and by its lanes when it is a step's own run. */
function ownerFiles(word: string): string[] {
  return laneOf(word) === undefined
    ? [word, ..."abcdefghijklmnopqrstuvwxyz".split("").map((lane) => `${word}${lane}`)].map(ownersFile)
    : [ownersFile(word)];
}

export default async function setup(): Promise<() => Promise<void>> {
  const started = Date.now();
  const prefix = stepPrefix();
  const word = stepWord(prefix);
  const release = holdRun(word);
  try {
    const access = readTestAccess();
    const owner = ownerClient(access);
    const member = memberClient(access);
    const findings = await preflight(access, owner, member, prefix);
    show(
      `Checked before run ${word}`,
      findings.map((finding) => finding.what),
    );
    const environmentId = await testEnvironment(member);
    const services = await memberServices(member);
    const before = await inventory(owner);
    show("Test Dokploy before", before);

    // Every step is tried even after another failed (runEveryStep); the run fails at the end, naming each.
    return async () => {
      try {
        await putAway({ access, owner, member, environmentId, services, before, prefix, word });
      } finally {
        release();
        console.log(`\nRun ${word} took ${String(Math.round((Date.now() - started) / 60_000))} min.`);
      }
    };
  } catch (error) {
    release();
    throw error;
  }
}

async function putAway(run: {
  readonly access: ReturnType<typeof readTestAccess>;
  readonly owner: ReturnType<typeof ownerClient>;
  readonly member: ReturnType<typeof memberClient>;
  readonly environmentId: string;
  readonly services: readonly string[];
  readonly before: readonly string[];
  readonly prefix: string;
  readonly word: string;
}): Promise<void> {
  const { owner, member, environmentId, prefix, word } = run;
  const steps: TeardownStep[] = [];
  const left: string[] = [];
  // The owners a trial wrote down, whose services Pitrus named without the run's prefix (src/owners.ts).
  const files = ownerFiles(word);
  const owners = files.flatMap(readOwners);
  const ofTheRun = (name: string): boolean => ofTheStep(name, prefix) || ofTheOwners(name, owners);
  const listed = async (kind: string): Promise<Json[]> =>
    (await servicesOf(owner, environmentId, kind)).filter((service) => ofTheRun(text(service, "name")));
  const [composes, applications, databases] = await Promise.all([
    listed("compose"),
    listed("applications"),
    listed("postgres"),
  ]);
  for (const compose of composes) {
    const name = text(compose, "name");
    left.push(name);
    steps.push({
      what: `the compose service ${name}`,
      run: async () => {
        await deleteCompose(owner, await composeService(owner, text(compose, "composeId")));
      },
    });
  }
  for (const application of applications) {
    const name = text(application, "name");
    left.push(name);
    steps.push({
      what: `the application ${name}`,
      run: async () => {
        const applicationId = text(application, "applicationId");
        await oneAtATime(() => owner.post("application.delete", { applicationId }, 600_000));
      },
    });
  }
  for (const database of databases) {
    const name = text(database, "name");
    left.push(name);
    steps.push({
      what: `the database ${name}`,
      run: () => wipeAndRemove(owner, text(database, "postgresId"), `${name}--wipe`),
    });
  }
  steps.push({ what: "the member's services", run: () => settleMemberServices(owner, member, run.services) });
  steps.push({
    what: "the member's projects",
    run: async () => {
      const projects = await memberProjects(member);
      const count = (await memberServices(member)).length;
      console.log(`\nThe member sees ${projects.join(", ")}, and ${String(count)} services.`);
      const missing = [TEST_PROJECT, PROTOTYPE_PROJECT].filter((project) => !projects.includes(project));
      if (missing.length > 0) throw new Error(`The member no longer sees ${missing.join(", ")}.`);
    },
  });
  const bucket = run.access.bucket;
  if (bucket !== undefined) {
    steps.push({
      what: "the run's folder of the bucket",
      run: async () => {
        const folder = stepBucketPrefix(word);
        const deleted = await emptyStorage(bucketStorage(bucket, folder), "the run's folder of the bucket");
        console.log(`\nThe run's folder of the bucket is empty; ${String(deleted)} objects deleted now.`);
      },
    });
  }
  steps.push({
    what: "the run's services",
    run: async () => {
      const still = (await Promise.all(["compose", "applications", "postgres"].map((kind) => listed(kind)))).flatMap(
        (found) => found.map((service) => text(service, "name")),
      );
      if (still.length > 0) throw new Error(`Services of the run are left: ${still.join(", ")}.`);
      console.log(`\nNo service of run ${word} is left in ${TEST_PROJECT}.`);
    },
  });
  steps.push({
    what: "the inventory",
    run: async () => {
      const after = await inventory(owner);
      show("Test Dokploy after", after);
      const changed = changes(run.before, after);
      if (changed.length === 0) console.log("\nThe inventory after is the inventory before.");
      else show("Changed meanwhile, by other runs or people (not a failure of this run)", changed);
    },
  });
  if (left.length > 0) show("Left by the run, deleted now", left);
  await runEveryStep(steps);
  // Every step succeeded: the services of the owners written down are gone.
  for (const file of files) forgetOwners(file);
}
