// The contract of the platform seam (docs/adr/0005-platform-seam.md), which the fake platform and each real
// platform replay. Everything a check creates carries the subject's unique word in its name, and is deleted by the
// check itself. Its scripts are POSIX shell, in the subset the fake platform reads.

import type { DatabaseFile, RenderedSettings } from "../seams/engine.js";
import { JOB_RESULT_MARKER, type JobTask, reportedExitCode } from "../seams/jobs.js";
import {
  type DatabaseDetails,
  type DatabaseHandle,
  type DatabaseRef,
  handleKey,
  type KnownDatabases,
  type NotCopiedSetting,
  type Observation,
  placeRef,
  type Platform,
  type PlatformSession,
  type PlatformStep,
  type ServerRef,
  serverRef,
  type StepOutcome,
} from "../seams/platform.js";
import { type ResourceName, resourceName, Secret } from "../seams/values.js";
import { type ContractCheck, ensure } from "./contract.js";

/** What the tests of a platform prepare for its contract. */
export interface PlatformContractSubject {
  readonly platform: Platform;
  readonly session: PlatformSession;
  /**
   * A running database the key sees, that Pitrus did not create and that the checks may configure, copy and put
   * back: a disposable one.
   */
  readonly existing: DatabaseRef;
  /** A database the key sees whose name is a resource name, but that Pitrus did not create. */
  readonly foreignNamed: ResourceName;
  /** The server of `existing`, where the agent of a check is deployed. */
  readonly server: ServerRef;
  /** The name the platform shows `server` by, `undefined` where it shows it without one. */
  readonly serverName: string | undefined;
  /**
   * The running settings of `existing` that the platform cannot give a copy, which a creation must report
   * (`StepOutcome.notCopied`), empty when it copies them all: give `existing` some it cannot copy, if any, so that the
   * check sees them reported.
   */
  readonly notCopied: readonly NotCopiedSetting[];
  /** An image that runs a POSIX shell, for the tasks and the agent of the checks. */
  readonly agentImage: string;
  /** Another image that does, as the agent of another version. */
  readonly otherAgentImage: string;
  /** Start-up settings the engine of `existing` accepts, rendered for the platform's channel, and a file. */
  readonly rendered: RenderedSettings;
  /**
   * From the start-up of `existing` as the platform reports it, the start-up a copy is created with in its place,
   * as a restore gives it (`Engine.restoredStartup`): one that differs from it, and still holds `rendered`.
   */
  copyStartup(original: RenderedSettings): RenderedSettings;
  readonly file: DatabaseFile;
  /**
   * Two tasks on the database image, as the engine of `existing` needs them: one that fills a data volume mounted at
   * a path before the database's first start, leaving a mark; one, after the start, that exits with 0 only if the
   * database runs on what the first left. The check reaches the database through the platform's network, by the host
   * name the platform gave the copy: it is written for the copy's details, as the platform reads them once started.
   */
  readonly seed: {
    fill(dataPath: string): JobTask;
    verify(copy: DatabaseDetails): JobTask;
  };
  /** A word unique to this run, in lower-case letters and digits, so that two runs never share a name. */
  readonly unique: string;
}

function stateOf(observation: Observation): string {
  return observation.state === "blocked" ? `blocked: ${observation.reason}` : observation.state;
}

/**
 * Runs a check's body, then its clean-up steps, each even if one before it failed. A failure of the body is the one
 * reported, so that a clean-up that fails in its turn (often for the same reason) does not hide it; the clean-up's
 * failures come with it.
 */
async function withCleanUp(body: () => Promise<void>, cleanUp: readonly (() => Promise<unknown>)[]): Promise<void> {
  let failure: { readonly error: unknown } | undefined;
  try {
    await body();
  } catch (error) {
    failure = { error };
  }
  const problems: unknown[] = [];
  for (const step of cleanUp) {
    try {
      await step();
    } catch (error) {
      problems.push(error);
    }
  }
  if (failure !== undefined) {
    if (problems.length === 0) throw failure.error;
    const message = failure.error instanceof Error ? failure.error.message : String(failure.error);
    throw new AggregateError(
      [failure.error, ...problems],
      `${message} Cleaning up afterwards failed too (${String(problems.length)}).`,
    );
  }
  if (problems.length > 0) {
    throw problems.length === 1 ? problems[0] : new AggregateError(problems, "Cleaning up failed.");
  }
}

/** Observes a step, applies what remains, and checks that it is then done. */
async function carryOut(session: PlatformSession, step: PlatformStep): Promise<StepOutcome> {
  const before = await session.observe(step);
  ensure(before.state !== "blocked", `${step.kind}: ${stateOf(before)}.`);
  if (before.state === "done") {
    return before.outcome;
  }
  const outcome = await session.apply(step, before);
  const after = await session.observe(step);
  ensure(after.state === "done" || after.state === "unknown", `${step.kind}: ${stateOf(after)} once applied.`);
  return after.state === "done" ? { ...outcome, ...after.outcome } : outcome;
}

function name(subject: PlatformContractSubject, detail: string): ResourceName {
  return resourceName({ purpose: "contract", owner: subject.unique, detail });
}

function shellTask(taskName: string, lines: readonly string[], extra: Partial<JobTask> = {}): JobTask {
  return {
    name: taskName,
    image: "agent",
    script: lines.join("\n"),
    variables: [],
    network: false,
    after: [],
    ...extra,
  };
}

/** Whether two start-ups are the same: channel, command, items and environment, its values compared. */
function sameStartup(a: RenderedSettings, b: RenderedSettings): boolean {
  const shape = (settings: RenderedSettings) =>
    JSON.stringify({
      channel: settings.channel,
      command: settings.channel === "arguments" ? (settings.command ?? null) : null,
      items: itemsOf(settings),
      environment: (settings.environment ?? []).map((variable) => [variable.name, variable.value.reveal()]),
    });
  return shape(a) === shape(b);
}

function itemsOf(settings: RenderedSettings): readonly string[] {
  return settings.channel === "arguments" ? settings.arguments : settings.lines;
}

function sameSettings(given: readonly NotCopiedSetting[] | undefined, expected: readonly NotCopiedSetting[]): boolean {
  const list = [...(given ?? [])].sort();
  return list.length === expected.length && [...expected].sort().every((setting, i) => list[i] === setting);
}

function containsRun(list: readonly string[], run: readonly string[]): boolean {
  return list.some((_, i) => run.every((item, j) => list[i + j] === item));
}

const SECRET_TEXT = "pitrus-contract-secret-value";

/** One step of each kind, with a secret in every place a step can carry one. */
function sampleSteps(subject: PlatformContractSubject): PlatformStep[] {
  const database: DatabaseHandle = { ref: subject.existing };
  const created: DatabaseHandle = { name: name(subject, "database") };
  const secret = Secret.of(SECRET_TEXT);
  return [
    {
      kind: "configure-database",
      database,
      rendered: subject.rendered,
      files: [subject.file, { path: "/etc/pitrus-contract-key", content: secret }],
      presence: "present",
    },
    { kind: "restart-database", database },
    { kind: "create-database", name: name(subject, "database"), like: subject.existing },
    { kind: "start-database", database: created },
    { kind: "stop-database", database: created },
    {
      kind: "run-job",
      job: {
        name: name(subject, "job"),
        database: created,
        agentImage: subject.agentImage,
        tasks: [
          shellTask("check", ["true"], { variables: [{ name: "PASSWORD", value: secret }] }),
          { ...subject.seed.fill("/data"), name: "fill" },
        ],
      },
    },
    { kind: "delete-job", name: name(subject, "job"), server: subject.server },
    {
      kind: "deploy-agent",
      agent: {
        name: name(subject, "agent"),
        server: subject.server,
        image: subject.agentImage,
        settings: [{ name: "SIGNING_KEY", value: secret }],
      },
    },
    {
      kind: "deploy-agent",
      agent: {
        name: name(subject, "agent"),
        server: subject.server,
        image: subject.otherAgentImage,
        settings: [{ name: "SIGNING_KEY", value: secret }],
      },
      replaces: true,
    },
    { kind: "delete-agent", name: name(subject, "agent"), server: subject.server },
    { kind: "delete-database", database: created },
  ];
}

/** The properties every platform has. */
export const platformContract: readonly ContractCheck<PlatformContractSubject>[] = [
  {
    name: "describes every kind of step to a person, without a session and without showing a secret",
    run(subject) {
      const created = { name: name(subject, "database") };
      const known: KnownDatabases = {
        [handleKey(created)]: {
          image: "image:1",
          host: "host",
          dataVolumes: ["volume"],
          dataPath: "/data",
          server: subject.server,
        },
        [handleKey({ ref: subject.existing })]: {
          image: "image:1",
          host: "host",
          dataVolumes: ["volume"],
          server: subject.server,
        },
      };
      for (const step of sampleSteps(subject)) {
        const instruction = subject.platform.describe(step, known);
        ensure(instruction.message.length > 0, `${step.kind}: an instruction without a message.`);
        ensure(instruction.missing.length === 0, `${step.kind}: an instruction lacks what is known.`);
        ensure(!JSON.stringify(instruction).includes(SECRET_TEXT), `${step.kind}: an instruction shows a secret.`);
        if (step.kind === "create-database") {
          for (const field of ["database", "dataVolumes", "host"] as const) {
            ensure(instruction.asks.includes(field), `A described creation does not ask for its ${field}.`);
          }
        }
        if (step.kind === "run-job") {
          const unknown = subject.platform.describe(step, {});
          ensure(unknown.missing.includes("image"), "A described job does not say it lacks the database image.");
          ensure(unknown.missing.includes("dataVolumes"), "A described job does not say it lacks the data volume.");
        }
      }
      return Promise.resolve();
    },
  },
  {
    name: "lists and reads the database the key sees, with its logs",
    async run(subject) {
      const listed = await subject.session.listDatabases();
      ensure(
        listed.some((database) => database.ref === subject.existing),
        "The database is not listed.",
      );
      const details = await subject.session.readDatabase({ ref: subject.existing });
      ensure(details !== undefined, "The database the key sees cannot be read.");
      ensure(details.host.length > 0 && details.port > 0, "The database has no host name or port.");
      ensure(details.dataVolumes.length > 0 && details.dataPath.length > 0, "The database has no data volume.");
      ensure(details.startup.channel === subject.platform.capabilities.settingsChannel, "Settings of another channel.");
      ensure(details.placeRef !== undefined, "The database's details do not give its place.");
      const summary = listed.find((database) => database.ref === subject.existing);
      ensure(summary?.placeRef === details.placeRef, "The listed database is not in the place its details give.");
      // Its jobs, its copies and its agent go on its server: the listing and the details agree on it, and on its name.
      ensure(details.server === subject.server, "The database's details do not give the server it runs on.");
      ensure(details.serverName === subject.serverName, "The database's details do not give its server's name.");
      ensure(
        summary.server === details.server && summary.serverName === details.serverName,
        "The listed database is not on the server its details give.",
      );
      ensure(details.serverName === undefined || details.serverName.length > 0, "The server's name is empty.");
      // A remote server is listed under the name it shows: manual mode matches the person's name with it.
      const servers = await subject.session.listServers();
      ensure(
        details.serverName === undefined ||
          servers.some((server) => server.ref === details.server && server.name === details.serverName),
        "The servers listed do not hold the database's server under its name.",
      );
      // Jobs and the agent reach it through the platform's network: the adapter tells it, always.
      ensure(details.onPlatformNetwork === true, "The details do not say the database joins the platform's network.");
      const logs = await subject.session.readDatabaseLogs({ ref: subject.existing }, 20);
      ensure(logs.length > 0, "A running database has no logs.");
      // The person is warned of a release the adapter was not verified against: the session names it.
      const release = await subject.session.release();
      ensure(release.name.trim().length > 0, "The session does not name the platform's release.");
    },
  },
  {
    name: "renames a database, whose host name, start-up, data and state stay",
    async run(subject) {
      const before = await subject.session.readDatabase({ ref: subject.existing });
      ensure(before !== undefined, "The database the key sees cannot be read.");
      const name = `Renamed ${subject.unique}`;
      await withCleanUp(async () => {
        const outcome = await subject.session.renameDatabase(subject.existing, name);
        ensure(outcome === "renamed", `The rename answers ${outcome}.`);
        const after = await subject.session.readDatabase({ ref: subject.existing });
        ensure(after?.name === name, "The details do not give the new name.");
        const listed = (await subject.session.listDatabases()).find((database) => database.ref === subject.existing);
        ensure(listed?.name === name, "The listing does not give the new name.");
        const kept = ({ host, port, startup, dataVolumes, status }: DatabaseDetails) =>
          JSON.stringify({ host, port, startup, dataVolumes, status });
        ensure(kept(after) === kept(before), "The rename changed more than the name.");
      }, [() => subject.session.renameDatabase(subject.existing, before.name)]);
      const again = await subject.session.readDatabase({ ref: subject.existing });
      ensure(again?.name === before.name, "The database did not take its first name back.");
    },
  },
  {
    name: "refuses to delete a database Pitrus did not create, or to take over one that has a Pitrus name",
    async run(subject) {
      const deletion = await subject.session.observe({ kind: "delete-database", database: { ref: subject.existing } });
      ensure(
        deletion.state === "blocked" && deletion.reason === "not-created-by-pitrus",
        `Deleting a database Pitrus did not create is ${stateOf(deletion)}.`,
      );
      const creation = await subject.session.observe({
        kind: "create-database",
        name: subject.foreignNamed,
        like: subject.existing,
      });
      ensure(
        creation.state === "blocked" && creation.reason === "name-taken",
        `Creating under the name of a database Pitrus did not create is ${stateOf(creation)}.`,
      );
    },
  },
  {
    name: "creates a copy with its settings and files, fills it before its first start, starts and deletes it",
    async run(subject) {
      const { session } = subject;
      const original = { ref: subject.existing };
      const configure: PlatformStep = {
        kind: "configure-database",
        database: original,
        rendered: subject.rendered,
        files: [subject.file],
        presence: "present",
      };
      const databaseName = name(subject, "database");
      const handle = { name: databaseName };
      const fillJob = name(subject, "fill");
      const verifyJob = name(subject, "verify");
      // Jobs of the core whose names extend those of the copy and of the job that fills it, as a name an adapter
      // derives for its own needs could: they are never taken for the adapter's (`derivedResourceName`).
      const neighbours = [name(subject, "fill-volume"), name(subject, "database-wipe")];
      const neighbour = (jobName: ResourceName): PlatformStep => ({
        kind: "run-job",
        job: {
          name: jobName,
          database: original,
          agentImage: subject.agentImage,
          tasks: [shellTask("only", ["true"])],
        },
      });
      await withCleanUp(async () => {
        await carryOut(session, configure);
        for (const jobName of neighbours) await carryOut(session, neighbour(jobName));
        const originalDetails = await session.readDatabase({ ref: subject.existing });
        const originalStartup = originalDetails?.startup;
        ensure(originalStartup !== undefined, "The database to copy is not there.");
        const startup = subject.copyStartup(originalStartup);
        ensure(!sameStartup(startup, originalStartup), "The start-up the check gives a copy is the original's.");
        const create: PlatformStep = { kind: "create-database", name: databaseName, like: subject.existing, startup };
        const first = await session.observe(create);
        ensure(first.state === "pending", `A database not created yet is ${stateOf(first)}.`);
        // What it creates, reported before anything else is done with it, a resumed step is given back.
        const reported: string[] = [];
        const created = await session.apply(create, first, (resource) => {
          reported.push(resource);
          return Promise.resolve();
        });
        ensure(created.database !== undefined && created.host !== undefined, "The creation gave no reference or host.");
        ensure(reported.length === 1, `The creation reported ${String(reported.length)} created resources, not one.`);
        const again = await session.observe(create, reported);
        ensure(again.state === "done" && again.outcome.database === created.database, "Not found again by name.");
        ensure(sameSettings(created.notCopied, subject.notCopied), "The creation does not report what it left out.");
        ensure(
          sameSettings(again.outcome.notCopied, subject.notCopied),
          "A creation found done does not report what it left out, which a resumed procedure reads.",
        );
        const details = await session.readDatabase(handle);
        ensure(details?.status === "never-started", "The copy is not there, unstarted.");
        ensure(
          details.server === subject.server && details.placeRef === originalDetails?.placeRef,
          "The copy is not on its original's server, in its place.",
        );
        ensure(details.onPlatformNetwork === true, "The copy of a database on the platform's network is not on it.");
        ensure(sameStartup(details.startup, startup), "The copy does not start as the step says, but as the original.");
        ensure(containsRun(itemsOf(details.startup), itemsOf(subject.rendered)), "The copy lacks the settings.");
        ensure(
          details.files.some((file) => file.path === subject.file.path),
          "The copy lacks the file.",
        );

        const fill: PlatformStep = {
          kind: "run-job",
          job: {
            name: fillJob,
            database: handle,
            agentImage: subject.agentImage,
            tasks: [subject.seed.fill(details.dataPath)],
          },
        };
        const filled = await carryOut(session, fill);
        const fillTask = subject.seed.fill(details.dataPath).name;
        const fillState = filled.job?.tasks[fillTask];
        ensure(fillState?.state === "exited" && fillState.exitCode === 0, "The job that fills the volume failed.");
        await carryOut(session, { kind: "start-database", database: handle });
        const started = await session.readDatabase(handle);
        ensure(started !== undefined, "The started copy cannot be read.");
        const verifyTask = subject.seed.verify(started);
        const verify: PlatformStep = {
          kind: "run-job",
          job: { name: verifyJob, database: handle, agentImage: subject.agentImage, tasks: [verifyTask] },
        };
        const verified = await carryOut(session, verify);
        const verifyState = verified.job?.tasks[verifyTask.name];
        ensure(
          verifyState?.state === "exited" && verifyState.exitCode === 0,
          "The database did not start on its fill.",
        );

        const refill = await session.observe({ ...fill, job: { ...fill.job, name: name(subject, "refill") } });
        ensure(
          refill.state === "blocked" && refill.reason === "volume-not-empty",
          `Filling a started database's volume is ${stateOf(refill)}.`,
        );
        const restart: PlatformStep = { kind: "restart-database", database: handle };
        const unknown = await session.observe(restart);
        ensure(unknown.state === "unknown", `Whether a restart is needed is ${stateOf(unknown)}, not unknown.`);
        await session.apply(restart, unknown);
        ensure((await session.readDatabase(handle))?.status === "running", "The database does not run once restarted.");
        ensure((await session.readDatabaseLogs(handle, 20)).length > 0, "The restarted database has no logs.");
        const stop: PlatformStep = { kind: "stop-database", database: handle };
        const running = await session.observe(stop);
        ensure(running.state === "pending", `Stopping a running database is ${stateOf(running)}, not pending.`);
        await carryOut(session, stop);
        ensure((await session.readDatabase(handle))?.status === "stopped", "The database does not stop.");
        const stopped = await session.observe(stop);
        ensure(stopped.state === "done", `Stopping a stopped database is ${stateOf(stopped)}, not done.`);
        await carryOut(session, { kind: "delete-database", database: handle });
        for (const jobName of neighbours) {
          const report = await session.readJob(jobName);
          const only = report?.tasks.only;
          ensure(only?.state === "exited" && only.exitCode === 0, "A job whose name extends another's was touched.");
          const kept = await session.observe(neighbour(jobName));
          ensure(kept.state === "done", `A job whose name extends another's is ${stateOf(kept)}.`);
        }
      }, [
        ...neighbours.map(
          (jobName) => () => carryOut(session, { kind: "delete-job", name: jobName, server: subject.server }),
        ),
        () => carryOut(session, { kind: "delete-job", name: fillJob, server: subject.server }),
        () => carryOut(session, { kind: "delete-job", name: verifyJob, server: subject.server }),
        () => carryOut(session, { kind: "delete-database", database: handle }),
        () => carryOut(session, { ...configure, presence: "absent" }),
      ]);
      ensure((await session.readDatabase(handle)) === undefined, "The deleted database is still there.");
      const back = await session.readDatabase(original);
      ensure(back !== undefined && !containsRun(itemsOf(back.startup), itemsOf(subject.rendered)), "Settings left.");
      ensure(!back.files.some((file) => file.path === subject.file.path), "The file is left on the original.");
    },
  },
  {
    name: "runs a job's tasks in the order of their dependencies, through its work volume, and reports each",
    async run(subject) {
      const { session } = subject;
      const jobName = name(subject, "job");
      const step: PlatformStep = {
        kind: "run-job",
        job: {
          name: jobName,
          database: { ref: subject.existing },
          agentImage: subject.agentImage,
          tasks: [
            shellTask("second", ["echo 'second'", "test \"$(cat '/work/order')\" = 'first'"], {
              workPath: "/work",
              after: ["first"],
            }),
            shellTask("first", ["echo 'hello'", "printf '%s' 'first' > '/work/order'"], { workPath: "/work" }),
            shellTask("fails", ["exit 3"]),
            shellTask("never", ["true"], { after: ["fails"] }),
            shellTask("killed", ["kill -KILL $$"]),
          ],
        },
      };
      await withCleanUp(async () => {
        const before = await session.observe(step);
        ensure(before.state === "pending", `A job not deployed yet is ${stateOf(before)}.`);
        await session.apply(step, before);
        const report = await session.readJob(jobName);
        ensure(report !== undefined, "The job is not found once run.");
        const { first, second, fails, never, killed } = report.tasks;
        ensure(first?.state === "exited" && first.exitCode === 0, "The first task did not exit with 0.");
        ensure(second?.state === "exited" && second.exitCode === 0, "A task ran before the one it waits for.");
        ensure(fails?.state === "exited" && fails.exitCode === 3, "A task's exit code is not reported.");
        ensure(never?.state !== "exited", "A task ran after the one it waits for failed.");
        // A task killed by a signal has no exit code of its own: a platform reports it stopped without a result, or
        // exited with what its shell or its container runtime makes of the signal (137 for SIGKILL), never with 0.
        ensure(
          killed !== undefined && killed.state !== "waiting" && killed.state !== "running",
          "A killed task is not reported as ended.",
        );
        ensure(!(killed.state === "exited" && killed.exitCode === 0), "A killed task is reported as a success.");
        const after = await session.observe(step);
        ensure(after.state === "blocked" && after.reason === "job-failed", `A failed job is ${stateOf(after)}.`);
        const failedTask = after.job?.tasks.fails;
        ensure(failedTask?.state === "exited" && failedTask.exitCode === 3, "The observation lacks the report.");
        const logs = await session.readJobLogs(jobName, "first", 20);
        ensure(logs.includes("hello"), "A task's output is not in its logs.");
        ensure(
          reportedExitCode("first", logs) === 0,
          `The last line of a task's logs is not its ${JOB_RESULT_MARKER}.`,
        );
        // A deletion names the job's server: the job of that name is not taken for one elsewhere, nor deleted.
        const elsewhere = serverRef(`pitrus-contract-${subject.unique}-elsewhere`);
        const misplaced = await session.observe({ kind: "delete-job", name: jobName, server: elsewhere });
        ensure(
          misplaced.state === "blocked" && misplaced.reason === "name-taken",
          `A deletion of the job on another server is ${stateOf(misplaced)}.`,
        );
      }, [() => carryOut(session, { kind: "delete-job", name: jobName, server: subject.server })]);
      ensure((await session.readJob(jobName)) === undefined, "The deleted job is still there.");
    },
  },
  {
    name: "deploys the agent, redeploys it when its settings or its image change, and deletes it",
    async run(subject) {
      const { session } = subject;
      const agentName = name(subject, "agent");
      const place = (await session.readDatabase({ ref: subject.existing }))?.placeRef;
      ensure(place !== undefined, "The database's details do not give its place.");
      const agent = { name: agentName, server: subject.server, placeRef: place, image: subject.agentImage };
      const deploy: PlatformStep = {
        kind: "deploy-agent",
        agent: { ...agent, settings: [{ name: "PITRUS_CONTRACT", value: "1" }] },
      };
      await withCleanUp(async () => {
        await carryOut(session, deploy);
        const changed = {
          kind: "deploy-agent",
          agent: { ...agent, settings: [{ name: "PITRUS_CONTRACT", value: "2" }] },
        } as const satisfies PlatformStep;
        const observed = await session.observe(changed);
        ensure(
          observed.state === "pending" && observed.remaining.includes("redeploy"),
          `A change of the agent's settings is ${stateOf(observed)}, without a redeployment.`,
        );
        await carryOut(session, changed);
        // Another version, with the same settings: the same service, deployed again; and back.
        const replaced: PlatformStep = {
          kind: "deploy-agent",
          agent: { ...changed.agent, image: subject.otherAgentImage },
          replaces: true,
        };
        for (const [step, other] of [
          [replaced, changed],
          [changed, replaced],
        ] as const) {
          const before = await session.observe(step);
          ensure(
            before.state === "pending" && before.remaining.includes("redeploy") && !before.remaining.includes("create"),
            `A change of the agent's image is ${stateOf(before)}, without a redeployment of the same service.`,
          );
          await carryOut(session, step);
          ensure((await session.observe(step)).state === "done", "The agent does not run the image it was given.");
          ensure((await session.observe(other)).state === "pending", "The agent is said to run two images.");
        }
        // The agent is where it was put: the same agent elsewhere is another, never taken for it.
        for (const elsewhere of [
          { ...agent, server: serverRef(`pitrus-contract-${subject.unique}-elsewhere`) },
          { ...agent, placeRef: placeRef(`pitrus-contract-${subject.unique}-elsewhere`) },
        ]) {
          const moved = await session.observe({ ...changed, agent: { ...changed.agent, ...elsewhere } });
          ensure(moved.state !== "done", "An agent deployed elsewhere is taken for the one asked for.");
        }
        ensure((await session.observe(changed)).state === "done", "The agent is not where it was deployed.");
        const misplaced = await session.observe({
          kind: "delete-agent",
          name: agentName,
          server: serverRef(`pitrus-contract-${subject.unique}-elsewhere`),
        });
        ensure(
          misplaced.state === "blocked" && misplaced.reason === "name-taken",
          `A deletion of the agent on another server is ${stateOf(misplaced)}.`,
        );
      }, [() => carryOut(session, { kind: "delete-agent", name: agentName, server: subject.server })]);
      const gone = await session.observe(deploy);
      ensure(gone.state === "pending" && gone.remaining.includes("create"), "The deleted agent is still there.");
    },
  },
];
