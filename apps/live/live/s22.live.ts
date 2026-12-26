// `pnpm --filter @pitrus/live s22`: the end criterion of S22 on the test Dokploy. Pitrus is
// installed from the files of its catalog template alone (catalog/dokploy/blueprints/pitrus, docs/adr/0038), imported
// into a compose service as Dokploy/templates has a template tried, the image of its service the only thing changed:
// the interface's image, built on the server from the commit with the agent's image of the same commit in it.
// - On the domain Dokploy generates, served over plain HTTP, Pitrus refuses to start and its page says why.
// - The person does what the page says: the domain served over HTTPS (the default certificate of Dokploy's proxy, never
//   one from a public authority), PITRUS_ORIGIN set to it, the service deployed again.
// - A person at the interface (Chromium, with a passkey) creates the first account with the setup token read in the
//   service's environment; the audit log records the address the proxy saw, not one a client claims.
// - The storage and the access with a sealed key, the panel at its name on Dokploy's network; then the agent of the
//   database's server installed, the database protected, a row written, and the database restored to the minute after
//   it and discarded, with the gestures of the trial of S17.
// No secret the trial knows shows in the logs of Pitrus's service, and the page logs no error. Afterwards, the
// services Pitrus created (the agent, jobs, a restored database left) and Pitrus itself are deleted; the global setup
// deletes what is left, empties the step's folder of the bucket and compares the inventories.
import { randomBytes } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";

import { expect as expectPage, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess, type TestAccess } from "../src/access.js";
import { stepBucketPrefix, testBucket } from "../src/bucket.js";
import { readBlueprint, TEMPLATE_ID } from "../src/catalog.js";
import { containerLogs, containers, deleteCompose } from "../src/compose.js";
import { createDatabase } from "../src/databases.js";
import { record, servicesOf, testEnvironment, text, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, serverImage } from "../src/image.js";
import { fromPage, installFromTemplate, type TemplateInstallation } from "../src/installation.js";
import { firstVisit, handOverKey, settle, T } from "../src/interface.js";
import { createdByTheTrial, ownersFile, ownersInPath, readOwners, writeOwners } from "../src/owners.js";
import { type Access, installAgent, protectDatabase } from "../src/protection-gestures.js";
import {
  databaseNamed,
  discardRestored,
  dokployDatabase,
  ENGLISH,
  minuteAfter,
  protectedDatabaseId,
  restoreToMinute,
  runSql,
  type SqlPlace,
  waitPast,
  windowReaches,
  writeRow,
} from "../src/restore-gestures.js";
import { holdRun, liveFolder } from "../src/run-lock.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { runEveryStep, type TeardownStep } from "../src/teardown.js";

/** The version of the database the trial protects and restores: one with incremental backups. */
const VERSION = 17;

/** The address of Dokploy's panel on its network, where a single server's Pitrus reaches it (ADR 0028). */
const PANEL = "http://dokploy:3000";

/** The person's time zone, other than UTC: the restore is confirmed in local time and in UTC. */
const TIME_ZONE = "Europe/Paris";

/** An address a client claims in X-Forwarded-For, which the proxy must not pass on as the client's (ADR 0039). */
const CLAIMED = "198.51.100.77";

const prefix = stepPrefix();
const run = randomBytes(3).toString("hex");
let access: TestAccess;
let owner: LiveClient;
let member: LiveClient;
let environmentId: string;
let image: string;
let postgresId: string;
let releaseTrial: (() => void) | undefined;

beforeAll(async () => {
  // One trial of the interface at a time on the machine: they name their agents alike (src/run-lock.ts).
  releaseTrial = holdRun("s22", join(liveFolder(), "interface-trials"));
  access = readTestAccess();
  owner = ownerClient(access);
  member = memberClient(access);
  environmentId = await testEnvironment(member);
  // The agent's image, then the interface's with it: the image the template's service runs in this trial.
  const agent = await buildImage(access, member, environmentId, AGENT_IMAGE, process.env.PITRUS_COMMIT);
  const server = await buildImage(access, member, environmentId, serverImage(agent.image), process.env.PITRUS_COMMIT);
  image = server.image;
  console.log(
    `Images ${server.image} and ${agent.image}, commit ${server.revision}` +
      (server.uncommittedChanges ? " (uncommitted changes left out)" : ""),
  );
  const name = `${prefix}pg-${String(VERSION)}`;
  postgresId = await createDatabase(owner, member, { environmentId, name, version: VERSION });
  await waitFor(
    `${name} to run`,
    async () =>
      record(await member.get("postgres.one", { postgresId }), "database").applicationStatus === "done"
        ? true
        : undefined,
    { timeoutMs: 600_000 },
  );
});

afterAll(() => {
  releaseTrial?.();
});

/** The names of the compose services of the test environment. */
async function composeNames(): Promise<Map<string, string>> {
  const services = await servicesOf(owner, environmentId, "compose");
  return new Map(services.map((service) => [text(service, "name"), text(service, "composeId")]));
}

/** Whether an address is private, loopback or link-local: not one the proxy would see a person come from. */
function privateAddress(address: string): boolean {
  const list = new BlockList();
  for (const [subnet, length] of [
    ["10.0.0.0", 8],
    ["172.16.0.0", 12],
    ["192.168.0.0", 16],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
  ] as const) {
    list.addSubnet(subnet, length, "ipv4");
  }
  for (const [subnet, length] of [
    ["fc00::", 7],
    ["fe80::", 10],
    ["::1", 128],
  ] as const) {
    list.addSubnet(subnet, length, "ipv6");
  }
  const plain = address.replace(/^::ffff:/iu, "");
  return list.check(plain, isIP(plain) === 6 ? "ipv6" : "ipv4");
}

/** The addresses the audit log recorded, the most recent first. */
async function auditAddresses(page: Page): Promise<{ action: string; ipAddress: string | null }[]> {
  const answer = await fromPage(page, "/api/audit-log");
  return (answer.body as { entries: { action: string; ipAddress: string | null }[] }).entries;
}

/**
 * Deletes the compose services Pitrus created: new since the trial started, named for an owner it wrote down; Pitrus
 * itself is deleted after them.
 */
async function putAway(before: ReadonlyMap<string, string>, pitrus: string): Promise<void> {
  const owners = readOwners(ownersFile(stepWord(prefix)));
  for (const [name, composeId] of await composeNames()) {
    if (name === pitrus || !createdByTheTrial(name, before, prefix, owners)) continue;
    console.log(`Deleting ${name}`);
    try {
      const appName = text(record(await owner.get("compose.one", { composeId }), "compose service"), "appName");
      await deleteCompose(owner, { composeId, appName });
    } catch (error) {
      console.log(`${name} could not be deleted: ${(error as Error).message}`);
    }
  }
}

it("installs Pitrus from its catalog template, protects a database and restores it", async () => {
  const name = `${prefix}pg-${String(VERSION)}`;
  const pitrusName = `${prefix}${TEMPLATE_ID}-${run}`;
  const storagePrefix = `${stepBucketPrefix(stepWord(prefix))}${run}`;
  const blueprint = readBlueprint();
  let before: ReadonlyMap<string, string> | undefined;
  const made: TemplateInstallation = {};
  let succeeded = false;
  try {
    before = await composeNames();

    // Installed from the template's files, as Dokploy's "Import" takes them, and deployed; on the generated domain,
    // over plain HTTP, Pitrus refuses to start and says why; the person serves the domain over HTTPS (src/installation.ts).
    const installed = await installFromTemplate(
      owner,
      {
        environmentId,
        name: pitrusName,
        description: "Pitrus S22 trial: Pitrus installed from its catalog template, deleted after",
      },
      blueprint,
      image,
      made,
      {
        beforeApi: (path) => {
          writeOwners(ownersFile(stepWord(prefix)), ownersInPath(path));
        },
        timezoneId: TIME_ZONE,
      },
    );
    console.log("Pitrus deployed from the template, refused over HTTP, then started over HTTPS");
    const { person, pitrus, setupToken } = installed;
    const { page } = person;
    expect(installed.unexpectedProblems, "errors of the page before Pitrus starts over HTTPS").toEqual([]);

    // The first visit, with the setup token as the person reads it in the service's environment.
    await firstVisit(page, setupToken);
    const signedUp = await auditAddresses(page);
    const address = signedUp.find((entry) => entry.ipAddress !== null)?.ipAddress ?? "";
    // Compared, never printed: the address is the person's.
    expect(isIP(address) !== 0, "an address is recorded for the account's creation").toBe(true);
    expect(privateAddress(address), "the address of the account's creation is the person's, not a proxy's").toBe(false);
    // A client that claims another address in X-Forwarded-For: the proxy does not pass it on, Pitrus records the
    // address the proxy saw.
    const claimed = await fromPage(page, "/api/sign-in/recovery-code", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": CLAIMED },
      body: JSON.stringify({ codes: ["AAAA-BBBB-CCCC-DDDD"] }),
    });
    expect(claimed.status, "a wrong recovery code").toBe(401);
    const latest = (await auditAddresses(page))[0];
    expect(latest?.ipAddress === address, "the address of a client that claims another is the one the proxy saw").toBe(
      true,
    );

    // The storage, the access with a sealed key, the panel at its name on Dokploy's network.
    await settle(page, "sealed", { ...testBucket(access), prefix: storagePrefix }, PANEL, access.member);

    // The agent of the database's server installed, and the database protected (src/protection-gestures.ts).
    const place = { owner, environmentId };
    const sealed: Access = { mode: "sealed", test: access, place };
    const database = { name, postgresId };
    await installAgent(page, sealed, database, "the installation");
    await protectDatabase(page, sealed, database, { what: "the protection" });
    await page.goto("/databases");
    await expectPage(page.getByTestId("databases").getByText(T.stateProtected, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    console.log(`${name} protected by the Pitrus of the template`);

    // Two rows, a minute apart, once the window has started; the database restored to the minute after the first, which
    // holds it and not the second, as the summary and the restored database's own SQL count; then discarded.
    const sqlPlace: SqlPlace = {
      owner,
      member,
      environmentId,
      jobPrefix: `${prefix}sql-${run}`,
      description: "Pitrus S22 trial: runs SQL in a test database, deleted after",
    };
    const databaseId = await protectedDatabaseId(page, name);
    await windowReaches(page, databaseId, new Date(0), "the first full backup");
    const first = await writeRow(sqlPlace, postgresId, 1);
    const target = minuteAfter(first);
    await waitPast(target);
    await writeRow(sqlPlace, postgresId, 2);
    await windowReaches(page, databaseId, target, "the log of the first row");
    await handOverKey(page, "sealed", undefined);
    const restoredName = await restoreToMinute(page, {
      texts: ENGLISH,
      target,
      timeZone: TIME_ZONE,
      place,
      what: "the template's Pitrus",
      rows: 1,
    });
    const planned = person.sent.filter((request) => request.path === "POST /api/restores").at(-1);
    expect(JSON.parse(planned?.body ?? "{}"), "the minute the restore went for").toMatchObject({
      target: target.toISOString(),
    });
    const restored = await databaseNamed(owner, environmentId, restoredName);
    if (restored === undefined) throw new Error(`${restoredName} is not on Dokploy.`);
    const counted = await runSql(sqlPlace, text(restored, "postgresId"), "SELECT count(*) FROM rows", "count");
    expect(counted, "the rows of the restored database").toBe("1");
    console.log(`${restoredName} holds ${counted} row(s), restored to ${target.toISOString()}`);
    await handOverKey(page, "sealed", undefined);
    await discardRestored(page, { texts: ENGLISH, restoredName, place, what: "the template's Pitrus" });
    expect(
      await databaseNamed(owner, environmentId, restoredName),
      "the restored database after its discard",
    ).toBeUndefined();

    // No secret the trial knows in the logs of Pitrus's service; no error in the page.
    const mainPassword = text(await dokployDatabase(owner, postgresId), "databasePassword");
    const secrets = [
      access.member.reveal(),
      testBucket(access).secretKey.reveal(),
      setupToken,
      mainPassword,
      "AGE-SECRET-KEY-",
    ];
    const container = (await containers(owner, pitrus)).get(TEMPLATE_ID);
    if (container === undefined) throw new Error("The container of Pitrus is not found.");
    const logs = await containerLogs(owner, pitrus, container, 5000);
    expect(
      logs.filter((line) => secrets.some((secret) => line.includes(secret))).length,
      "lines of Pitrus's logs that show a secret",
    ).toBe(0);
    expect(person.problems, "errors of the page").toEqual([]);
    succeeded = true;
  } finally {
    const snapshot = before;
    const { person, pitrus } = made;
    const steps: TeardownStep[] = [{ what: "the browser", run: async () => person?.browser.close() }];
    if (snapshot !== undefined) {
      steps.push({ what: "the services Pitrus created", run: () => putAway(snapshot, pitrusName) });
    }
    if (pitrus !== undefined) {
      steps.push({ what: "Pitrus", run: () => deleteCompose(owner, pitrus) });
    }
    await runEveryStep(steps).catch((error: unknown) => {
      if (succeeded) throw error;
      console.log((error as Error).message);
    });
  }
});
