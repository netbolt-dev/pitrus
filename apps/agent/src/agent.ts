// The agent: one process that runs a worker for each database of its settings, writes its state to the bucket and
// sends its heartbeat after each state stored (architecture, section 4.2; docs/adr/0017). A worker that fails is
// started again after a delay; the others go on.

import {
  ageStreamEncryption,
  type AgentState,
  type DatabaseState,
  type Engine,
  readAgentState,
  readObjectBytes,
  stateKey,
  type StreamEncryption,
  writeAgentState,
} from "@pitrus/core";

import { Alerts, call, type Fetch } from "./alerts.js";
import { type AgentStorage, type AgentTiming, DatabaseWorker, DEFAULT_TIMING, PLACE_TAG } from "./database-worker.js";
import { AgentStore } from "./local-store.js";
import { errorText, type Logger } from "./log.js";
import type { AgentSettings, DatabaseSettings } from "./settings.js";
import { backoff, sleep } from "./util.js";

/** The rhythms of the agent itself. */
export interface SupervisorTiming extends AgentTiming {
  /** How often the state is written, and the heartbeat sent. */
  readonly stateEvery: number;
  /** The first wait before an alert the channel refused goes again; thirty seconds outside the tests. */
  readonly alertRetryMin?: number;
}

export const DEFAULT_SUPERVISOR_TIMING: SupervisorTiming = { ...DEFAULT_TIMING, stateEvery: 60_000 };

/** The agent's rhythms: production's, then the delays of its settings (docs/adr/0031), then the tests' own. */
export function agentTiming(
  delays: Partial<SupervisorTiming>,
  tests: Partial<SupervisorTiming> = {},
): SupervisorTiming {
  return { ...DEFAULT_SUPERVISOR_TIMING, ...delays, ...tests };
}

/** What the agent is made of. */
export interface AgentOptions {
  readonly settings: AgentSettings;
  readonly storage: AgentStorage;
  /** The engine of a database: one per database, so that each keeps its own files. */
  readonly engineFor: (database: DatabaseSettings) => Engine;
  readonly log: Logger;
  readonly encryption?: StreamEncryption;
  readonly timing?: Partial<SupervisorTiming>;
  readonly fetch?: Fetch;
  readonly now?: () => Date;
}

const MAX_STATE_BYTES = 4 * 1024 * 1024;

/** The agent. */
export class Agent {
  readonly #options: AgentOptions;
  readonly #timing: SupervisorTiming;
  readonly #store: AgentStore;
  readonly #alerts: Alerts;
  readonly #now: () => Date;
  readonly #stop = new AbortController();
  readonly #workers = new Map<string, DatabaseWorker>();
  readonly #states = new Map<string, DatabaseState>();
  #sequence = 0;
  #running: Promise<void> | undefined;

  constructor(options: AgentOptions) {
    this.#options = options;
    this.#timing = agentTiming(options.settings.delays, options.timing);
    this.#store = new AgentStore(options.settings.dataPath);
    this.#now = options.now ?? (() => new Date());
    this.#alerts = new Alerts(
      {
        agent: options.settings.agent,
        ...(options.settings.alertUrl === undefined ? {} : { url: options.settings.alertUrl }),
        format: options.settings.alertFormat,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        after: this.#timing.failureAlertAfter,
        repeat: 6 * 3_600_000,
        keeping: { load: () => this.#store.alerts(), save: (memory) => this.#store.saveAlerts(memory) },
        ...(this.#timing.alertRetryMin === undefined ? {} : { retryMin: this.#timing.alertRetryMin }),
        now: this.#now,
      },
      options.log,
    );
  }

  /** Runs the agent until `stop`. */
  start(): Promise<void> {
    this.#running ??= this.#run();
    return this.#running;
  }

  /** Stops the workers, then writes a last state. */
  async stop(): Promise<void> {
    this.#stop.abort();
    for (const worker of this.#workers.values()) worker.stop();
    await this.#running;
  }

  #isStopped(): boolean {
    return this.#stop.signal.aborted;
  }

  async #run(): Promise<void> {
    const { settings, log } = this.#options;
    log.info("Agent starts", {
      agent: settings.agent,
      databases: settings.databases.length,
      tagPlaces: settings.storage.tagPlaces,
    });
    await this.#alerts.restore({
      databases: settings.databases.map((database) => database.id),
      aliveAt: await this.#store.aliveAt(),
      aliveEvery: this.#timing.stateEvery,
    });
    this.#sequence = await this.#firstSequence();
    const workers = settings.databases.map((database) => this.#supervise(database));
    const states = this.#stateLoop();
    await Promise.all(workers);
    await states;
    await this.#writeState();
    await this.#alerts.close();
    log.info("Agent stopped");
  }

  /** Runs one database's worker, again after a delay when it fails. */
  async #supervise(database: DatabaseSettings): Promise<void> {
    const { log } = this.#options;
    let failures = 0;
    while (!this.#isStopped()) {
      const worker = this.#worker(database);
      this.#workers.set(database.id, worker);
      try {
        await worker.run();
        if (this.#isStopped() || database.abandoned) return;
      } catch (error) {
        failures++;
        log.error("A database's worker failed", { database: database.id, error: errorText(error), failures });
      } finally {
        worker.stop();
      }
      await sleep(backoff(failures, this.#timing.retryMin, this.#timing.retryMax * 5), this.#stop.signal);
    }
  }

  #worker(database: DatabaseSettings): DatabaseWorker {
    const { settings, storage, log } = this.#options;
    return new DatabaseWorker({
      agent: settings.agent,
      settings: database,
      engine: this.#options.engineFor(database),
      storage,
      signingKey: settings.signingKey,
      masterKey: settings.masterKey,
      encryption: this.#options.encryption ?? ageStreamEncryption,
      store: this.#store.database(database.id),
      log,
      alerts: this.#alerts,
      timing: this.#timing,
      tagPlaces: settings.storage.tagPlaces,
      deleteStaleUploads: settings.storage.deleteStaleUploads,
      now: this.#now,
    });
  }

  /** The sequence of the next state: after the one recorded here and the one stored, whichever is later. */
  async #firstSequence(): Promise<number> {
    const { settings, storage, log } = this.#options;
    const local = await this.#store.sequence();
    let stored: number | undefined;
    try {
      const bytes = await readObjectBytes(storage, stateKey(settings.agent), MAX_STATE_BYTES);
      if (bytes !== undefined) {
        stored = readAgentState(bytes, settings.signingKey.verifyingKey, settings.agent).sequence;
      }
    } catch (error) {
      log.warn("The stored state could not be read", { error: errorText(error) });
    }
    return Math.max(local ?? -1, stored ?? -1) + 1;
  }

  async #stateLoop(): Promise<void> {
    while (!this.#isStopped()) {
      await sleep(this.#timing.stateEvery, this.#stop.signal);
      if (this.#isStopped()) break;
      await this.#writeState();
    }
  }

  /** Writes the state, after the index parts it counts, then sends the heartbeat. */
  async #writeState(): Promise<void> {
    const { settings, storage, log } = this.#options;
    const state: AgentState = {
      agent: settings.agent,
      sequence: this.#sequence,
      written: this.#now(),
      databases: this.#options.settings.databases.flatMap((database) => {
        // A worker that has not read its chains yet reports what the previous one did.
        const worker = this.#workers.get(database.id);
        const current = worker?.loaded === true ? worker.state() : this.#states.get(database.id);
        if (current !== undefined) this.#states.set(database.id, current);
        return current === undefined ? [] : [current];
      }),
    };
    try {
      await this.#store.saveSequence(this.#sequence, this.#now());
      this.#sequence++;
      await storage.put(
        stateKey(settings.agent),
        writeAgentState(state, settings.signingKey),
        settings.storage.tagPlaces ? { tags: { [PLACE_TAG]: "state" } } : {},
      );
      this.#alerts.resolved("upload-failing", undefined);
    } catch (error) {
      this.#alerts.failing("upload-failing", undefined, { error });
      log.warn("The state could not be written", { error: errorText(error) });
      return;
    }
    if (settings.heartbeatUrl !== undefined) {
      try {
        await call(this.#options.fetch ?? fetch, settings.heartbeatUrl, { method: "GET" });
      } catch (error) {
        log.warn("The heartbeat could not be sent", { error: errorText(error) });
      }
    }
  }
}
