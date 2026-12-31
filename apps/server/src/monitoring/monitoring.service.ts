import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import {
  type AgentId,
  agentId,
  type Alert,
  alertKey,
  alertRequest,
  type ChainIndex,
  checkReadiness,
  databaseId,
  type DatabaseId,
  type DatabaseRef,
  monitoringRound,
  type PlatformSession,
  parseVerifyingKey,
  pruneProgress,
  type RepositoryIssue,
  type RepositoryProgress,
  type RepositoryReport,
  type RepositoryWatch,
  type RestoreRefusal,
  type StateSightings,
  unusableObjects,
  verifyRepository,
} from "@pitrus/core";
import { eq, ne } from "drizzle-orm";
import { z } from "zod";

import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, masterKey, monitoring, protectedDatabases } from "../database/schema.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { AGENT_SCHEDULE } from "../registry/agent-schedule.js";
import { followLabels, labelOf } from "../registry/labels.js";
import { RetentionService } from "../retention/retention.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { MONITORING_PORTS, type MonitoringPorts } from "./monitoring.ports.js";

type Name = (typeof monitoring.$inferSelect)["name"];

const progressSchema = z.object({
  states: z.record(z.string(), z.number().int().nonnegative()),
  indexes: z.record(z.string(), z.number().int().nonnegative()),
});
const retiredSchema = z.array(z.string());
const sightingsSchema = z.record(
  z.string(),
  z.object({ sequence: z.number().int().nonnegative(), changedAt: z.iso.datetime() }),
);
const sentSchema = z.record(z.string(), z.string());
const sinceSchema = z.record(z.string(), z.iso.datetime());
const readinessSchema = z.record(
  z.string(),
  z.object({
    agent: z.string(),
    database: z.string(),
    databaseName: z.string().optional(),
    refusal: z.enum(["unreadable-startup", "detached"]).nullable(),
    checkedAt: z.iso.datetime(),
  }),
);
type Readiness = z.infer<typeof readinessSchema>;

/** A protected database, as the interface knows it: its agent, its identifier there, and its reference on the platform. */
export interface ProtectedDatabase {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly ref: DatabaseRef;
}

/**
 * What `checkDatabases` found for one protected database: checked, with why a restore would refuse if it would; gone
 * from the platform, whose previous answer is forgotten; or not read, with the error, which the caller shows as it
 * shows the platform's errors and never writes to a log as is. A failure keeps the previous answer and its time.
 */
export type DatabaseCheck = Pick<ProtectedDatabase, "agent" | "database"> &
  (
    | { readonly status: "checked"; readonly refusal?: RestoreRefusal }
    | { readonly status: "gone" }
    | { readonly status: "failed"; readonly error: unknown }
  );

/** How many issues a round writes to the log one by one; the others are counted. */
const ISSUES_LOGGED = 20;

/** Why a round could not read the repository. */
export type MonitoringStatus = "not-configured" | "storage-unreachable" | "checked";

/** What the last round found, as the screens show it. */
export interface MonitoringSnapshot {
  readonly status: MonitoringStatus;
  /** What is missing for the monitoring to run, when it is not configured. */
  readonly missing: readonly ("storage" | "master-key")[];
  /** When the repository was last read in full. */
  readonly checkedAt?: Date;
  /** When the last round ran, whatever it found. */
  readonly attemptedAt?: Date;
  readonly watch?: RepositoryWatch;
  /** Whether each protected database could still be restored when the platform was last read. */
  readonly readiness: Readiness;
  /** The failures found, of the agents' repository and of the platform, as alerts. */
  readonly alerts: readonly Alert[];
  /**
   * Since when each failure lasts, by `alertKey`, by the interface's clock: the round that first found it, or for a
   * silent agent the last change of its state that the interface saw.
   */
  readonly since: Readonly<Record<string, Date>>;
}

/**
 * The monitoring of the interface (architecture, section 3.6; docs/adr/0023-monitoring.md): at each round, it verifies
 * the repository from the certification key, reading only the index parts added since the previous round and checking
 * objects against the listing, computes each database's restore window, and alerts through the channel on an agent
 * silent for too long, a repository that does not verify, and a database whose restore the platform would now make
 * refuse. The agents alert on their own failures; the interface never says that a failure is over.
 */
@Injectable()
export class MonitoringService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger("Monitoring");
  /** The indexes of the last round, so that the next one reads only the parts added since. */
  #indexes: readonly ChainIndex[] = [];
  /** The objects the last round found unusable although an index lists them. */
  #unusable: ReadonlySet<string> = new Set();
  /** The issues the last round alerted on, as the log names them. */
  #issues: ReadonlySet<string> = new Set();
  #snapshot: MonitoringSnapshot = { status: "not-configured", missing: [], readiness: {}, alerts: [], since: {} };
  #round: Promise<MonitoringSnapshot> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(MONITORING_PORTS) private readonly ports: MonitoringPorts,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(RetentionService) private readonly retention: RetentionService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.monitorEvery > 0) this.#schedule(Math.min(this.config.monitorEvery, 10_000));
  }

  onApplicationShutdown(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
  }

  #schedule(delay: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      void this.check().finally(() => {
        this.#schedule(this.config.monitorEvery);
      });
    }, delay);
    this.#timer.unref();
  }

  /**
   * What the last round found. A round that found the storage or the master key missing may predate their setting:
   * what is missing is read again, so that the screens never ask for what is already in place.
   */
  snapshot(): MonitoringSnapshot {
    if (this.#snapshot.status !== "not-configured") return this.#snapshot;
    return { ...this.#snapshot, missing: this.#missing().missing };
  }

  /** The storage and the master key, and which of them is missing. */
  #missing() {
    const storage = this.settings.storageAccess();
    const master = this.database.select({ key: masterKey.certificationKey }).from(masterKey).get();
    const missing = [
      ...(storage === undefined ? ["storage" as const] : []),
      ...(master === undefined ? ["master-key" as const] : []),
    ];
    return { storage, master, missing };
  }

  /** Runs a round now, or waits for the one running. */
  check(): Promise<MonitoringSnapshot> {
    this.#round ??= this.#check().finally(() => {
      this.#round = undefined;
    });
    return this.#round;
  }

  /**
   * Reads, through a platform session the server holds for a procedure, whether each protected database could still
   * be restored as the platform now starts and runs it, and alerts on a refusal at the next round. The server holds no
   * platform key of its own (architecture, section 6): this runs whenever an administrator hands one over. Each
   * database is checked for itself: one the platform cannot read does not stop the others.
   */
  async checkDatabases(
    session: PlatformSession,
    databases: readonly ProtectedDatabase[],
  ): Promise<readonly DatabaseCheck[]> {
    const readiness: Record<string, Readiness[string]> = { ...this.#read("readiness", readinessSchema, {}) };
    const results: DatabaseCheck[] = [];
    for (const protectedDatabase of databases) {
      const { agent, database } = protectedDatabase;
      const key = `${agent}/${database}`;
      try {
        const details = await session.readDatabase({ ref: protectedDatabase.ref });
        if (details === undefined) {
          // Gone from the platform: an answer about it would say what is no longer true.
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a record keyed by agent and database
          delete readiness[key];
          results.push({ agent, database, status: "gone" });
          continue;
        }
        followLabels(this.database, [details]);
        const engine = this.ports.engine(details.engine);
        if (engine === undefined) throw new Error(`No engine named ${details.engine}.`);
        const checked = checkReadiness(engine, protectedDatabase, details, this.clock.now());
        readiness[key] = {
          agent: checked.agent,
          database: checked.database,
          ...(checked.databaseName === undefined ? {} : { databaseName: checked.databaseName }),
          refusal: checked.refusal ?? null,
          checkedAt: checked.checkedAt.toISOString(),
        };
        results.push({
          agent,
          database,
          status: "checked",
          ...(checked.refusal === undefined ? {} : { refusal: checked.refusal }),
        });
      } catch (error) {
        results.push({ agent, database, status: "failed", error });
      }
    }
    this.#write("readiness", readiness);
    await this.check();
    return results;
  }

  /**
   * The chains of one database that the last round verified, from the certification key, and the objects it found
   * unusable: what a restore window and a restore source are computed from (docs/adr/0033). Empty before a round read
   * the repository.
   */
  chainsOf(agent: AgentId, database: DatabaseId): { chains: readonly ChainIndex[]; unusable: ReadonlySet<string> } {
    return {
      chains: this.#indexes.filter((index) => index.agent === agent && index.database === database),
      unusable: this.#unusable,
    };
  }

  /**
   * Retires an agent the interface removed, the one gesture that does (in the v1, the clean-up of its installation,
   * before a new agent takes its server): it is marked retired in the registry, and the monitoring no longer shows it
   * nor alerts on it, nor reports its documents as gone at the next verification. The list of the agents retired kept
   * here is what the monitoring and the retention read; the registry's state follows it. Synchronous, so that the
   * gesture's transaction holds it.
   */
  retireAgent(agent: AgentId): void {
    const retired = new Set(this.#read("retired_agents", retiredSchema, []));
    retired.add(agent);
    this.#write("retired_agents", [...retired].sort());
    this.database
      .update(agents)
      .set({ state: "retired", updatedAt: this.clock.now().toISOString() })
      .where(eq(agents.id, agent))
      .run();
    this.#write("progress", pruneProgress(this.#progress(), retired));
    // Its chains stay until the retention deletes them: of an agent retired, every database is abandoned.
    const readiness = Object.fromEntries(
      Object.entries(this.#read("readiness", readinessSchema, {})).filter(([, entry]) => entry.agent !== agent),
    );
    this.#write("readiness", readiness);
    const sightings = Object.fromEntries(
      Object.entries(this.#read("state_sightings", sightingsSchema, {})).filter(([kept]) => kept !== agent),
    );
    this.#write("state_sightings", sightings);
    this.#indexes = this.#indexes.filter((index) => index.agent !== agent);
  }

  async #check(): Promise<MonitoringSnapshot> {
    const now = this.clock.now();
    const { storage, master, missing } = this.#missing();
    const readiness = this.#read("readiness", readinessSchema, {});
    if (storage === undefined || master === undefined) {
      this.#snapshot = { status: "not-configured", missing, attemptedAt: now, readiness, alerts: [], since: {} };
      return this.#snapshot;
    }
    const retired = new Set(this.#read("retired_agents", retiredSchema, []));
    let report: RepositoryReport;
    try {
      report = await verifyRepository(this.ports.storage(storage, this.outbound.rule), {
        certificationKey: parseVerifyingKey(master.key),
        objects: "listed",
        known: pruneProgress(this.#progress(), retired),
        indexes: this.#indexes,
      });
    } catch (error) {
      // An error of the storage itself: network, access. Its message names no secret, but is not repeated anyway.
      this.#log.warn(`The repository could not be read (${error instanceof Error ? error.name : "error"}).`);
      this.#snapshot = { ...this.#snapshot, status: "storage-unreachable", missing: [], attemptedAt: now, readiness };
      return this.#snapshot;
    }
    const previous = this.#read("alerts_sent", sentSchema, {});
    // What the retention explains of the absences, from the chains the previous round verified (docs/adr/0035).
    const { explained, deleted } = this.retention.explain(report);
    const refused = new Set(report.issues.map((issue) => issue.key));
    const mismatched = this.retention.mismatched(report, refused);
    const round = monitoringRound({
      report,
      now,
      engine: (name) => this.ports.engine(name),
      retired,
      explained,
      deleted,
      mismatched,
      fullBackupEvery: this.#scheduleOf(),
      readiness: Object.values(readiness).map((entry) => ({
        agent: agentId(entry.agent),
        database: databaseId(entry.database),
        ...(entry.databaseName === undefined ? {} : { databaseName: entry.databaseName }),
        ...(entry.refusal === null ? {} : { refusal: entry.refusal }),
        checkedAt: new Date(entry.checkedAt),
      })),
      sent: previous,
      silentAfter: this.config.silentAfter,
      uploadLagWarning: this.config.uploadLagWarning,
      sightings: this.#sightings(),
    });
    this.#write("progress", round.progress);
    this.#write(
      "state_sightings",
      Object.fromEntries(
        Object.entries(round.sightings).map(([agent, seen]) => [
          agent,
          { sequence: seen.sequence, changedAt: seen.changedAt.toISOString() },
        ]),
      ),
    );
    // The checks of databases no longer protected go: their refusal would alert forever.
    const protectedKeys = new Set(round.readiness.map((entry) => `${entry.agent}/${entry.database}`));
    const kept = Object.fromEntries(Object.entries(readiness).filter(([key]) => protectedKeys.has(key)));
    if (Object.keys(kept).length !== Object.keys(readiness).length) this.#write("readiness", kept);
    this.#indexes = report.agents.flatMap((agent) => agent.chains);
    this.#unusable = unusableObjects(report.issues);
    this.#logIssues(round.watch.issues);
    await this.#alert(round.due, previous, round.sent);
    // Then what the retention lets go, from this round's chains: never from an object it refused.
    try {
      await this.retention.afterRound(report, refused, storage);
    } catch (error) {
      this.#log.warn(`The retention did not run (${error instanceof Error ? error.name : "error"}).`);
    }
    const { watch, failing: alerts } = round;
    this.#snapshot = {
      status: "checked",
      missing: [],
      checkedAt: now,
      attemptedAt: now,
      watch,
      readiness: kept,
      alerts,
      since: this.#since(alerts, watch, now),
    };
    return this.#snapshot;
  }

  /**
   * Writes to the log what the verification found wrong, which neither the alert nor the screens name: each issue once,
   * its kind and its key, at the round that first finds it, then that it is no longer found. An issue seen by one round
   * alone leaves its trace there.
   */
  #logIssues(issues: readonly RepositoryIssue[]): void {
    const found = new Set(issues.map((issue) => `${issue.kind} ${issue.key}`));
    const write = (names: readonly string[], one: (name: string) => void, others: (count: number) => void) => {
      names.slice(0, ISSUES_LOGGED).forEach(one);
      if (names.length > ISSUES_LOGGED) others(names.length - ISSUES_LOGGED);
    };
    write(
      [...found].filter((name) => !this.#issues.has(name)),
      (name) => {
        this.#log.warn(`The verification found: ${name}`);
      },
      (count) => {
        this.#log.warn(`The verification found ${String(count)} more.`);
      },
    );
    write(
      [...this.#issues].filter((name) => !found.has(name)),
      (name) => {
        this.#log.log(`No longer found: ${name}`);
      },
      (count) => {
        this.#log.log(`${String(count)} more are no longer found.`);
      },
    );
    this.#issues = found;
  }

  /**
   * Since when each failure of this round lasts: kept from the round that first found it, and forgotten once it is no
   * longer found, so that a failure that comes back counts from its return. A silent agent counts from the last change
   * of its state the interface saw.
   */
  #since(alerts: readonly Alert[], watch: RepositoryWatch, now: Date): Record<string, Date> {
    const previous = this.#read("alerts_since", sinceSchema, {});
    const changes = new Map(watch.agents.map((agent) => [agent.agent as string, agent.lastChange]));
    const since: Record<string, Date> = {};
    for (const alert of alerts) {
      const key = alertKey(alert);
      const silent = alert.kind === "agent-silent" && alert.agent !== undefined ? changes.get(alert.agent) : undefined;
      const found = previous[key];
      since[key] = silent ?? (found === undefined ? now : new Date(found));
    }
    this.#write(
      "alerts_since",
      Object.fromEntries(Object.entries(since).map(([key, date]) => [key, date.toISOString()])),
    );
    return since;
  }

  /** Sends the alerts due through the channel; one that fails goes again at the next round. */
  async #alert(
    due: readonly Alert[],
    previous: Readonly<Record<string, string>>,
    sent: Readonly<Record<string, string>>,
  ): Promise<void> {
    const channel = this.settings.alertAddress();
    if (channel === undefined) return;
    const kept = new Map(Object.entries(sent));
    for (const failure of due) {
      // The database as the screens show it: its name of now, and where it is, which tells it from another of that name.
      const label = failure.database === undefined ? undefined : labelOf(this.database, failure.database);
      const alert: Alert =
        label === undefined
          ? failure
          : {
              ...failure,
              databaseName: label.name,
              ...(label.place.length === 0 ? {} : { databasePlace: label.place }),
            };
      try {
        await this.ports.send(channel.url, alertRequest(alert, channel.format), this.outbound.rule);
        this.#log.log(`Alert sent: ${alert.kind}`);
      } catch (error) {
        this.#log.warn(
          `An alert could not be sent: ${alert.kind} (${error instanceof Error ? error.message : "error"})`,
        );
        const key = alertKey(alert);
        const before = previous[key];
        if (before === undefined) kept.delete(key);
        else kept.set(key, before);
      }
    }
    this.#write("alerts_sent", Object.fromEntries(kept));
  }

  /**
   * How often each database the interface protects takes a full backup: the schedule its procedures write in the
   * agent's settings. A database it does not protect, or no longer does, is not compared with any.
   */
  #scheduleOf(): (agent: AgentId, database: DatabaseId) => number | undefined {
    const known = new Set(
      this.database
        .select({ id: protectedDatabases.id, agentId: protectedDatabases.agentId })
        .from(protectedDatabases)
        .where(ne(protectedDatabases.state, "abandoned"))
        .all()
        .map((row) => `${row.agentId}/${row.id}`),
    );
    return (agent, database) => (known.has(`${agent}/${database}`) ? AGENT_SCHEDULE.fullEvery : undefined);
  }

  /** When the interface saw each agent's state change, by its own clock. */
  #sightings(): StateSightings {
    return Object.fromEntries(
      Object.entries(this.#read("state_sightings", sightingsSchema, {})).map(([agent, seen]) => [
        agent,
        { sequence: seen.sequence, changedAt: new Date(seen.changedAt) },
      ]),
    );
  }

  #progress(): RepositoryProgress {
    return this.#read("progress", progressSchema, { states: {}, indexes: {} });
  }

  #read<T>(name: Name, schema: z.ZodType<T>, fallback: T): T {
    const row = this.database
      .select({ value: monitoring.value })
      .from(monitoring)
      .where(eq(monitoring.name, name))
      .get();
    if (row === undefined) return fallback;
    const parsed = schema.safeParse(row.value);
    return parsed.success ? parsed.data : fallback;
  }

  #write(name: Name, value: unknown): void {
    const updatedAt = this.clock.now().toISOString();
    this.database
      .insert(monitoring)
      .values({ name, value, updatedAt })
      .onConflictDoUpdate({ target: monitoring.name, set: { value, updatedAt } })
      .run();
  }
}
