// The agent on the test Dokploy, as the product runs it: databases of the person's given to the member, activated by
// the core's procedures through the Dokploy adapter with the member's key, the agent deployed by the adapter on the
// image built from the commit, its repository under the step's prefix of the test bucket, and its heartbeat and
// alerts sent to the receiver. Every secret of the trial is kept, so that no log may show one.

import { randomBytes } from "node:crypto";

import {
  activatePlan,
  ageStreamEncryption,
  agentId,
  type AgentDefinition,
  type AgentId,
  type AgentState,
  certifyAgent,
  type ChainIndex,
  configureAgentPlan,
  type DatabaseDetails,
  databaseId,
  type DatabaseId,
  deactivatePlan,
  deriveCertificationKey,
  installAgentPlan,
  type KeyPair,
  type ObjectStorage,
  type Plan,
  type ProcedureProgress,
  procedureId,
  type ProcedureResult,
  findAgentState,
  resourceName,
  restoreWindow,
  type RestoreWindow,
  runProcedure,
  Secret,
  SigningKey,
  type TaskVariable,
  verifyRepository,
  type RepositoryReport,
  type ResourceName,
} from "@pitrus/core";
import { DEFAULT_SLOT, ENGINE_NAME, PostgresEngine } from "@pitrus/engine-postgres";
import { DokployPlatform, type DokploySession } from "@pitrus/platform-dokploy";

import type { LiveClient, TestAccess, TestBucket } from "./access.js";
import { bucketStorage, emptyStorage, stepBucketPrefix } from "./bucket.js";
import {
  composeService,
  containerLogs,
  containers,
  type ComposeService,
  deleteCompose,
  onServer,
  runOnce,
} from "./compose.js";
import { records, sleep, text } from "./dokploy.js";
import { creationLockFolder } from "./run-lock.js";
import { type KnownSecret, SecretSearch } from "./secrets.js";
import { type RunnerQuery, SqlRunner } from "./sql-runner.js";
import type { Receiver } from "./receiver.js";

/** A database of the trial, once created and given to the member. */
export interface TrialDatabase {
  readonly version: number;
  readonly id: DatabaseId;
  readonly postgresId: string;
  readonly details: DatabaseDetails;
  readonly replication: Secret;
  abandoned: boolean;
  /** A word that, once it changes, asks the agent for a full backup, which starts a new chain. */
  fullBackupRequest?: string;
}

/** A password of letters and digits. */
function password(): Secret {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  return Secret.of(Array.from(randomBytes(24), (byte) => alphabet[byte % alphabet.length]).join(""));
}

/**
 * Waits for every promise, so that none still runs when the caller goes on, and fails with the first failure.
 */
async function settledAll(promises: readonly Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(promises)).find((result) => result.status === "rejected");
  if (failed !== undefined) throw failed.reason;
}

/** Keeps a procedure's progress in memory, as the server would in its database. */
class MemoryProgress {
  #progress: ProcedureProgress | undefined;
  read(): Promise<ProcedureProgress | undefined> {
    return Promise.resolve(this.#progress);
  }
  write(progress: ProcedureProgress): Promise<void> {
    this.#progress = progress;
    return Promise.resolve();
  }
}

/** The person: the trial runs with a key, accepts the notices beforehand, and is never asked anything. */
const PERSON = {
  act: () => Promise.reject(new Error("The trial asks nothing of the person.")),
  apply: () => Promise.reject(new Error("The trial runs with a key, never by hand.")),
  tell: () => Promise.reject(new Error("The trial reads every fact from the platform.")),
};

export class AgentTrial {
  readonly engine = new PostgresEngine();
  readonly signingKey = SigningKey.generate();
  readonly agent: AgentId;
  readonly agentName: ResourceName;
  readonly databases: TrialDatabase[] = [];
  readonly heartbeatToken = randomBytes(16).toString("hex");
  readonly alertToken = randomBytes(16).toString("hex");
  readonly session: DokploySession;
  readonly storage: ObjectStorage;
  /** Every line the trial printed, which no secret may be in either. */
  readonly printed: string[] = [];
  /** Settings added to those of ADR 0017, or put in place of one of the same name, such as a schedule. */
  readonly extraSettings: TaskVariable[] = [];
  /** The engine that activates a database, by version, when it is not `engine`: with other activation settings. */
  readonly activationEngines = new Map<number, PostgresEngine>();

  private constructor(
    readonly access: TestAccess,
    readonly member: LiveClient,
    readonly environmentId: string,
    readonly image: string,
    readonly bucket: TestBucket,
    readonly prefix: string,
    readonly master: KeyPair,
    readonly receiver: Receiver,
    /** The step's word (`s10`), which starts every owner the core derives a name from. */
    readonly step: string,
    /** The remote server of the databases, the agent and the jobs (`PITRUS_LIVE_SERVER`); the panel's own without one. */
    readonly serverId: string | undefined,
  ) {
    this.agent = agentId(`${step}-agent`);
    this.agentName = resourceName({ purpose: "agent", owner: `${step}-agent` });
    // Its creations wait for those of the other trials of the machine (src/run-lock.ts).
    this.session = new DokployPlatform({
      url: access.url,
      agentEnvironment: environmentId,
      creationLock: creationLockFolder(),
    }).open(access.member);
    this.storage = bucketStorage(bucket, prefix);
  }

  static async start(options: {
    readonly access: TestAccess;
    readonly member: LiveClient;
    readonly environmentId: string;
    readonly image: string;
    readonly bucket: TestBucket;
    readonly prefix: string;
    readonly receiver: Receiver;
    readonly step: string;
    readonly serverId?: string;
  }): Promise<AgentTrial> {
    const master = await ageStreamEncryption.generateKeyPair();
    return new AgentTrial(
      options.access,
      options.member,
      options.environmentId,
      options.image,
      options.bucket,
      options.prefix,
      master,
      options.receiver,
      options.step,
      options.serverId,
    );
  }

  log(line: string): void {
    this.printed.push(line);
    console.log(line);
  }

  /** Every known secret of the trial, with what it is. */
  get secrets(): KnownSecret[] {
    return [
      { what: "the owner's API key", value: this.access.owner.reveal() },
      { what: "the member's API key", value: this.access.member.reveal() },
      { what: "the storage's access key", value: this.bucket.accessKey.reveal() },
      { what: "the storage's secret key", value: this.bucket.secretKey.reveal() },
      { what: "the agent's signing key", value: this.signingKey.toText().reveal() },
      { what: "the master private key", value: this.master.privateKey.reveal() },
      { what: "the token of the heartbeat's address", value: this.heartbeatToken },
      { what: "the token of the alerts' address", value: this.alertToken },
      ...this.databases.flatMap((database) => [
        { what: `the replication password of ${database.details.name}`, value: database.replication.reveal() },
        ...(database.details.mainPassword === undefined
          ? []
          : [{ what: `the main password of ${database.details.name}`, value: database.details.mainPassword.reveal() }]),
      ]),
    ];
  }

  /** The search for the trial's secrets, through which it checks and prints what it read (`SecretSearch`). */
  get search(): SecretSearch {
    return new SecretSearch(this.secrets);
  }

  /** Adds a database the member sees, by its name in Dokploy. */
  async addDatabase(name: string, version: number, postgresId: string): Promise<TrialDatabase> {
    const summary = (await this.session.listDatabases()).find((database) => database.name === name);
    if (summary === undefined) throw new Error(`The member does not see ${name}.`);
    const details = await this.session.readDatabase({ ref: summary.ref });
    if (details === undefined) throw new Error(`The member cannot read ${name}.`);
    const database: TrialDatabase = {
      version,
      id: databaseId(`${this.step}-db-${String(version)}`),
      postgresId,
      details,
      replication: password(),
      abandoned: false,
    };
    this.databases.push(database);
    return database;
  }

  /** The agent's settings, as ADR 0017 lists them, for the databases given. */
  settings(databases: readonly TrialDatabase[]): TaskVariable[] {
    const receiver = this.receiver;
    const base: TaskVariable[] = [
      { name: "PITRUS_AGENT_SETTINGS_VERSION", value: "1" },
      { name: "PITRUS_AGENT_ID", value: this.agent },
      { name: "PITRUS_AGENT_SIGNING_KEY", value: this.signingKey.toText() },
      { name: "PITRUS_MASTER_PUBLIC_KEY", value: this.master.publicKey },
      { name: "PITRUS_S3_ENDPOINT", value: this.bucket.endpoint },
      { name: "PITRUS_S3_REGION", value: this.bucket.region },
      { name: "PITRUS_S3_BUCKET", value: this.bucket.bucket },
      { name: "PITRUS_S3_PREFIX", value: this.prefix },
      { name: "PITRUS_S3_ACCESS_KEY", value: this.bucket.accessKey },
      { name: "PITRUS_S3_SECRET_KEY", value: this.bucket.secretKey },
      { name: "PITRUS_HEARTBEAT_URL", value: Secret.of(receiver.url("heartbeat", this.heartbeatToken)) },
      { name: "PITRUS_ALERT_URL", value: Secret.of(receiver.url("alert", this.alertToken)) },
      {
        name: "PITRUS_DATABASES",
        value: JSON.stringify(
          databases.map((database) => ({
            id: database.id,
            name: database.details.name,
            engine: ENGINE_NAME,
            host: database.details.host,
            port: database.details.port,
            account: "pitrus",
            ...(database.abandoned ? { abandoned: true } : {}),
            ...(database.fullBackupRequest === undefined ? {} : { fullBackupRequest: database.fullBackupRequest }),
          })),
        ),
      },
      ...databases.map((database) => ({
        name: `PITRUS_DATABASE_PASSWORD_${database.id.toUpperCase().replaceAll("-", "_")}`,
        value: database.replication,
      })),
    ];
    const extra = new Set(this.extraSettings.map((variable) => variable.name));
    return [...base.filter((variable) => !extra.has(variable.name)), ...this.extraSettings];
  }

  /** The agent's service, with the databases given. */
  definition(databases: readonly TrialDatabase[]): AgentDefinition {
    const first = this.databases[0];
    if (first === undefined) throw new Error("No database yet.");
    return {
      name: this.agentName,
      server: first.details.server,
      ...(first.details.placeRef === undefined ? {} : { placeRef: first.details.placeRef }),
      image: this.image,
      settings: this.settings(databases),
    };
  }

  /** The agent's latest state, verified with its key (docs/adr/0061); the refusal of the newest when none verifies. */
  async agentState(agent: AgentId): Promise<AgentState | undefined> {
    const reading = await findAgentState(this.storage, agent, this.signingKey.verifyingKey);
    const [refusal] = reading.refusals;
    if (reading.state === undefined && refusal !== undefined) throw refusal;
    return reading.state;
  }

  /**
   * Runs a procedure to its end, with the member's key, again while it waits on the agent. `confirmation` is what the
   * person types to confirm a destructive one, such as the discarding of a restored database.
   */
  async run(
    plan: Plan,
    timeoutMs = 1_200_000,
    confirmation?: string,
    progress = new MemoryProgress(),
  ): Promise<ProcedureResult> {
    const started = Date.now();
    for (;;) {
      const result = await runProcedure(plan, {
        access: { mode: "key", session: this.session },
        person: PERSON,
        progress,
        storage: this.storage,
        agentState: (agent) => this.agentState(agent),
        acknowledged: true,
        ...(confirmation === undefined ? {} : { confirmation }),
        onEvent: (event) => {
          this.log(
            `  ${plan.procedure} ${plan.id}: ${event.step} ${event.event}${event.detail === undefined ? "" : ` (${event.detail})`}`,
          );
        },
      });
      if (result.state === "finished") return result;
      if (result.state === "unconfirmed") {
        throw new Error(`The procedure ${plan.procedure} ${plan.id} asks for a confirmation.`);
      }
      if (result.state === "blocked") {
        const details: string[] = [];
        if (result.job !== undefined) {
          details.push(JSON.stringify(result.job.tasks));
          for (const task of Object.keys(result.job.tasks)) {
            const lines = await this.session.readJobLogs(result.job.name, task, 40).catch(() => []);
            details.push(`${task}:`, ...this.search.masked(lines));
          }
        }
        throw new Error(
          `The procedure ${plan.procedure} ${plan.id} is blocked at ${result.step}: ${result.reason}\n${details.join("\n")}`,
        );
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(`The procedure ${plan.procedure} ${plan.id} still waits at ${result.step}.`);
      }
      // The agent's state comes every ten seconds in the trials that shorten it: a step that waits on it ends sooner.
      await sleep(5000);
    }
  }

  /** Installs the agent with no database: its certificate, its service, its first state. */
  async install(): Promise<void> {
    const certificate = certifyAgent(
      { agent: this.agent, signingKey: this.signingKey.verifyingKey, issued: new Date() },
      deriveCertificationKey(this.master.privateKey),
    );
    await this.run(
      installAgentPlan({
        id: procedureId(`${this.step}install`),
        agent: this.agent,
        certificate,
        definition: this.definition([]),
      }),
    );
  }

  /** Activates a database: the agent then tracks it with those activated before. */
  async activate(database: TrialDatabase): Promise<void> {
    await this.keepAgentLogs();
    await this.run(this.#activation(database, [database]));
    this.activated.add(database.id);
  }

  /**
   * Activates several databases at once, through the same procedure as one at a time, each with the agent's settings
   * for all of them. Each runs its procedure up to the agent's redeployment, all together. Then the first goes on and
   * redeploys the agent once; the others find it done and wait to see their database tracked. The agent never
   * tracks a database whose activation has not reached that point, and is redeployed once instead of once each.
   */
  async activateTogether(databases: readonly TrialDatabase[]): Promise<void> {
    await this.keepAgentLogs();
    const runs = databases.map((database) => {
      const plan = this.#activation(database, databases);
      const agentStep = plan.steps.findIndex((step) => step.id === "agent");
      if (agentStep < 0) throw new Error("The activation has no step that redeploys the agent.");
      return {
        database,
        plan,
        before: { ...plan, steps: plan.steps.slice(0, agentStep) },
        progress: new MemoryProgress(),
      };
    });
    await settledAll(runs.map((item) => this.run(item.before, undefined, undefined, item.progress)));
    // The shorter plan finished: its progress goes on as the whole plan's, which follows it step for step.
    for (const item of runs) {
      const progress = await item.progress.read();
      if (progress !== undefined) await item.progress.write({ ...progress, status: "running" });
    }
    const [first, ...others] = runs;
    if (first === undefined) return;
    await this.run(first.plan, undefined, undefined, first.progress);
    await settledAll(others.map((item) => this.run(item.plan, undefined, undefined, item.progress)));
    for (const database of databases) this.activated.add(database.id);
  }

  /** A database's activation, the agent redeployed with it, those given, and those activated before. */
  #activation(database: TrialDatabase, activating: readonly TrialDatabase[]): Plan {
    const tracked = this.databases.filter((item) => activating.includes(item) || this.activated.has(item.id));
    return activatePlan({
      id: procedureId(`${this.step}activate${String(database.version)}`),
      engine: this.activationEngines.get(database.version) ?? this.engine,
      version: String(database.version),
      database: database.details,
      databaseId: database.id,
      replication: { account: "pitrus", password: database.replication },
      channel: "arguments",
      agentImage: this.image,
      agent: { id: this.agent, definition: this.definition(tracked) },
    });
  }

  readonly activated = new Set<DatabaseId>();

  /** Redeploys the agent with the settings of the databases it tracks, as the person changes them. */
  async configure(id: string): Promise<void> {
    await this.keepAgentLogs();
    const tracked = this.databases.filter((item) => this.activated.has(item.id));
    await this.run(configureAgentPlan({ id: procedureId(`${this.step}${id}`), definition: this.definition(tracked) }));
  }

  /** Deactivates a database, its settings left in place: the agent abandons it. */
  async deactivate(database: TrialDatabase, timeoutMs: number): Promise<void> {
    await this.keepAgentLogs();
    database.abandoned = true;
    const tracked = this.databases.filter((item) => this.activated.has(item.id));
    await this.run(
      deactivatePlan({
        id: procedureId(`${this.step}deactivate${String(database.version)}`),
        engine: this.engine,
        version: String(database.version),
        database: database.details,
        databaseId: database.id,
        replication: { account: "pitrus", password: database.replication },
        channel: "arguments",
        agentImage: this.image,
        agent: { id: this.agent, definition: this.definition(tracked) },
        removeSettings: false,
      }),
      timeoutMs,
    );
  }

  /**
   * The repository, verified with the master key, as a restore reads it. By default every object is downloaded and
   * its digest checked, which takes as long as the repository is large: once, at the end of a trial. `size` only
   * compares the sizes the storage reports, for a wait that reads the repository again and again.
   */
  async verify(objects: "digest" | "size" = "digest"): Promise<RepositoryReport> {
    return verifyRepository(this.storage, {
      certificationKey: deriveCertificationKey(this.master.privateKey).verifyingKey,
      master: { key: this.master.privateKey, encryption: ageStreamEncryption },
      objects,
    });
  }

  /** A database's chains, from the repository, its objects checked by their size only (`verify`). */
  async chains(database: TrialDatabase): Promise<ChainIndex[]> {
    return (await this.verify("size")).agents
      .flatMap((agent) => agent.chains)
      .filter((chain) => chain.database === database.id);
  }

  /** A database's restore window, from the repository alone, its objects checked by their size only. */
  async window(database: TrialDatabase): Promise<RestoreWindow> {
    return restoreWindow(await this.chains(database), { engine: this.engine, now: new Date(Date.now() + 1000) });
  }

  /**
   * Runs SQL in every database given, through their main account, from a job on the agent's image, and returns each
   * database's output, by version. The passwords go through the job's environment in Dokploy, never its file.
   * `pg_isready` names the user and the database too: without them it would try `pitrus` on `pitrus`, the image's
   * user, which the database refuses with a FATAL line in its log.
   */
  async sql(databases: readonly TrialDatabase[], sql: string, name: string): Promise<Map<number, string>> {
    const answers = await this.queries(
      databases.map((database) => ({ database, sql })),
      name,
    );
    return new Map(databases.map((database, index) => [database.version, answers[index] ?? ""]));
  }

  /**
   * Runs each query in its database, all from one job, and returns their outputs in order: one job, deployed once,
   * for queries of several databases, an original and its copy among them.
   */
  async queries(
    queries: readonly { readonly database: TrialDatabase; readonly sql: string }[],
    name: string,
  ): Promise<string[]> {
    if (queries.length === 0) return [];
    const answered = await this.#askRunner(queries);
    if (answered !== undefined) return answered;
    const script = queries
      .map(
        ({ database }, index) =>
          `i=0; until pg_isready -q -h ${database.details.host} -U ${database.details.mainUser} -d app || ` +
          `[ "$i" -ge 180 ]; do i=$((i + 1)); sleep 1; done; ` +
          `printf 'sql-%s %s\\n' ${String(index)} "$(PGPASSWORD="$P${String(index)}" ` +
          `psql -X -q -At -v ON_ERROR_STOP=1 -h ${database.details.host} -U ${database.details.mainUser} -d app ` +
          `-c "$SQL${String(index)}" | tr '\\n' ' ')"`,
      )
      .join("\n");
    const env = queries
      .flatMap(({ database, sql }, index) => {
        const main = database.details.mainPassword;
        if (main === undefined)
          throw new Error(`The member does not read the main password of ${database.details.name}.`);
        return [`SQL${String(index)}=${JSON.stringify(sql)}`, `P${String(index)}=${JSON.stringify(main.reveal())}`];
      })
      .join("\n");
    const lines = await runOnce(this.member, {
      environmentId: this.environmentId,
      ...onServer(this.serverId),
      name,
      description: `Pitrus ${this.step.toUpperCase()}: runs SQL in the test databases, deleted after`,
      composeFile: [
        "services:",
        "  sql:",
        `    image: ${JSON.stringify(this.image)}`,
        '    restart: "no"',
        "    environment:",
        ...queries.flatMap((_, index) => [
          `      SQL${String(index)}: "\${SQL${String(index)}}"`,
          `      P${String(index)}: "\${P${String(index)}}"`,
        ]),
        `    command: ["sh", "-c", ${JSON.stringify(script.replaceAll("$", "$$$$"))}]`,
        "    networks: [dokploy-network]",
        "networks:",
        "  dokploy-network:",
        "    external: true",
        "",
      ].join("\n"),
      env,
      container: "sql",
      timeoutMs: 600_000,
    });
    const results = new Map<number, string>();
    for (const line of lines) {
      const match = /^sql-(\d+) (.*)$/u.exec(line);
      if (match?.[1] !== undefined) results.set(Number(match[1]), (match[2] ?? "").trim());
    }
    return queries.map(({ database }, index) => {
      const answer = results.get(index);
      if (answer === undefined) throw new Error(`No answer from ${database.details.name}:\n${lines.join("\n")}`);
      return answer;
    });
  }

  /** The SQL runner of the trial, once deployed, and the number of each database's password in it. */
  #runner: { readonly runner: SqlRunner; readonly passwords: ReadonlyMap<DatabaseId, number> } | undefined;

  /**
   * Deploys the SQL runner for the trial's databases (src/sql-runner.ts): their queries, and their restored copies',
   * which keep the original's main password, then take seconds instead of a job each. A runner that does not start, or
   * stops answering, leaves the trial to a job per query. PITRUS_LIVE_SQL_RUNNER=off keeps to the jobs.
   */
  async startSqlRunner(): Promise<void> {
    if (process.env.PITRUS_LIVE_SQL_RUNNER === "off" || this.databases.length === 0) return;
    const passwords = new Map<DatabaseId, number>();
    const values: string[] = [];
    for (const database of this.databases) {
      const main = database.details.mainPassword;
      if (main === undefined) return;
      passwords.set(database.id, values.length);
      values.push(main.reveal());
    }
    const folder = `${stepBucketPrefix(this.step)}sql-${randomBytes(4).toString("hex")}/`;
    const started = Date.now();
    try {
      const runner = await SqlRunner.deploy(this.member, {
        environmentId: this.environmentId,
        ...onServer(this.serverId),
        name: `${this.step}-sql`,
        image: this.image,
        bucket: this.bucket,
        folder,
        storage: bucketStorage(this.bucket, folder),
        passwords: values,
        description: `Pitrus ${this.step.toUpperCase()}: answers the trial's SQL, deleted after`,
        log: (line) => {
          this.log(line);
        },
      });
      this.#runner = { runner, passwords };
      this.log(`The SQL runner answers, ${String(Math.round((Date.now() - started) / 1000))} s after its deployment.`);
    } catch (error) {
      this.log(
        `The SQL runner did not start (${error instanceof Error ? error.message : "an error"}): a job per query.`,
      );
    }
  }

  /** Deletes the SQL runner and empties its folder of the bucket. */
  async stopSqlRunner(): Promise<void> {
    const current = this.#runner;
    this.#runner = undefined;
    if (current === undefined) return;
    await current.runner.delete();
    await emptyStorage(current.runner.storage, "the SQL runner's folder of the bucket");
  }

  /** Asks the runner, if every database is one of its own; gives nothing when the trial must run a job instead. */
  async #askRunner(
    queries: readonly { readonly database: TrialDatabase; readonly sql: string }[],
  ): Promise<string[] | undefined> {
    const current = this.#runner;
    if (current === undefined) return undefined;
    const asked: RunnerQuery[] = [];
    for (const { database, sql } of queries) {
      const password = current.passwords.get(database.id);
      if (password === undefined) return undefined;
      asked.push({ host: database.details.host, user: database.details.mainUser, password, sql });
    }
    try {
      return await current.runner.ask(asked);
    } catch (error) {
      const message = error instanceof Error ? error.message : "an error";
      this.#runner = undefined;
      this.log(`The SQL runner stopped answering (${message}): a job per query from now on.`);
      return undefined;
    }
  }

  /** Writes a row in each database given, and returns the time of each commit. */
  async write(databases: readonly TrialDatabase[], name: string): Promise<Map<number, Date>> {
    const answers = await this.sql(
      databases,
      "CREATE TABLE IF NOT EXISTS rows (id bigserial PRIMARY KEY, at timestamptz NOT NULL); " +
        "INSERT INTO rows (at) VALUES (clock_timestamp()) RETURNING (extract(epoch FROM at) * 1000)::bigint",
      name,
    );
    return new Map([...answers].map(([version, answer]) => [version, new Date(Number(answer.split(" ").at(-1)))]));
  }

  /** The state of the agent's slot in each database given: its `wal_status`, or `none`. */
  async slots(databases: readonly TrialDatabase[], name: string): Promise<Map<number, string>> {
    return this.sql(
      databases,
      `SELECT coalesce((SELECT wal_status FROM pg_replication_slots WHERE slot_name = '${DEFAULT_SLOT}'), 'none')`,
      name,
    );
  }

  /** Deletes the agent's service and waits until its container is gone: it writes nothing more to the bucket. */
  async deleteAgent(): Promise<void> {
    const deployed = records(
      ((await this.member.get("environment.one", { environmentId: this.environmentId })) as Record<string, unknown>)
        .compose,
    ).some((item) => item.name === this.agentName);
    if (deployed) await deleteCompose(this.member, await this.agentService());
  }

  /** Stops the agent's service through Dokploy, as a person or a reboot would. */
  async stopAgent(): Promise<void> {
    await this.member.post("compose.stop", { composeId: (await this.agentService()).composeId }, 600_000);
  }

  async startAgent(): Promise<void> {
    await this.member.post("compose.start", { composeId: (await this.agentService()).composeId }, 600_000);
  }

  /** Stops databases through Dokploy, one after the other. */
  async stopDatabases(databases: readonly TrialDatabase[]): Promise<void> {
    for (const database of databases) {
      await this.member.post("postgres.stop", { postgresId: database.postgresId }, 600_000);
    }
  }

  async startDatabases(databases: readonly TrialDatabase[]): Promise<void> {
    for (const database of databases) {
      await this.member.post("postgres.start", { postgresId: database.postgresId }, 600_000);
    }
  }

  /**
   * The agent container's CPU and memory, as `docker stats` gives them through Dokploy, which only the owner's key
   * reads: a measure of the trial, not something the product does.
   */
  async agentStats(
    owner: LiveClient,
  ): Promise<{ readonly cpuPercent: number; readonly memoryMib: number } | undefined> {
    const service = await this.agentService();
    const stats = records(await owner.get("swarm.getContainerStats", onServer(service.serverId))).find((item) =>
      String(item.Name).startsWith(`${service.appName}-agent-`),
    );
    if (stats === undefined) return undefined;
    const memory = /^([\d.]+)([KMG]i?B)/u.exec(String(stats.MemUsage));
    const factor: Record<string, number> = { KiB: 1 / 1024, MiB: 1, GiB: 1024, kB: 1 / 1024, MB: 1, GB: 1024 };
    return {
      cpuPercent: Number.parseFloat(String(stats.CPUPerc)),
      memoryMib: memory?.[1] === undefined ? Number.NaN : Number(memory[1]) * (factor[memory[2] ?? "MiB"] ?? 1),
    };
  }

  /** The agent's compose service, once deployed. */
  async agentService(): Promise<ComposeService> {
    const environment = await this.member.get("environment.one", { environmentId: this.environmentId });
    const compose = records((environment as Record<string, unknown>).compose).find(
      (item) => item.name === this.agentName,
    );
    if (compose === undefined) throw new Error("The agent's service is not deployed.");
    return composeService(this.member, text(compose, "composeId"));
  }

  /** The last lines of each database's own log, by version, read through the platform with the member's key. */
  async databaseLogs(lines = 5_000): Promise<Map<number, readonly string[]>> {
    const logs = new Map<number, readonly string[]>();
    for (const database of this.databases) {
      logs.set(database.version, await this.session.readDatabaseLogs({ ref: database.details.ref }, lines));
    }
    return logs;
  }

  /** The lines of the agent's current container, kept for the search for secrets. */
  async agentLogs(): Promise<string[]> {
    const service = await this.agentService();
    const container = (await containers(this.member, service)).get("agent");
    if (container === undefined) return [];
    const lines = await containerLogs(this.member, service, container, 10_000);
    this.#agentLines.set(text(container, "containerId"), lines);
    return lines;
  }

  /** Every container of the agent, by its identifier, with the lines read from it last. */
  readonly #agentLines = new Map<string, string[]>();

  /**
   * Reads the lines of the agent's current container, before a redeployment replaces it and its logs with it. Does
   * nothing before the agent is deployed.
   */
  async keepAgentLogs(): Promise<void> {
    const deployed = records(
      ((await this.member.get("environment.one", { environmentId: this.environmentId })) as Record<string, unknown>)
        .compose,
    ).some((item) => item.name === this.agentName);
    if (deployed) await this.agentLogs();
  }

  /** Every line read from every container of the agent, the current one read again. */
  async allAgentLogs(): Promise<string[]> {
    await this.keepAgentLogs();
    return [...this.#agentLines.values()].flat();
  }
}
