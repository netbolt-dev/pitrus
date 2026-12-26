import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import type { OwnImageEnd } from "@pitrus/core";

import { type Actor, AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { ProceduresService } from "../procedures/procedures.service.js";
import { ApiError, type ErrorCode } from "../security/api-error.js";
import { SettingsService } from "../settings/settings.service.js";
import type { PlatformAccessMode } from "../audit/audit-actions.js";
import { UPDATE_PORTS, type UpdatePorts } from "./ports.js";
import { newer, type Release } from "./releases.js";

/**
 * An update asked in this process: `deploying` while the platform works; `failed` once it said that the deployment
 * failed, the former version still running; `stuck` when this process still runs although the platform said the new
 * version was deployed, or did not say in time.
 */
export interface UpdateRun {
  readonly version: string;
  readonly state: "deploying" | "failed" | "stuck";
}

export interface UpdateStatus {
  /** The version this server runs, or null when it was built from sources. */
  readonly current: string | null;
  /** The newest version anyone can install, as last read. */
  readonly latest: Release | null;
  /** Whether that version comes after this one. */
  readonly available: boolean;
  readonly checkedAt: string | null;
  /** The last look at the versions failed: `latest` is then what an earlier one found. */
  readonly checkFailed: boolean;
  /** Whether Pitrus looks by itself (`PITRUS_CHECK_UPDATES`). */
  readonly automatic: boolean;
  /** How this installation reaches the platform, or null before it is chosen: by hand, no key updates Pitrus. */
  readonly access: PlatformAccessMode | null;
  readonly run: UpdateRun | null;
}

const REFUSALS = {
  unseen: "update_service_unseen",
  "not-editable": "update_not_editable",
  "not-taken": "update_not_taken",
} as const satisfies Record<string, ErrorCode>;

/** The first look, once the server has started: a restart loop never asks the registry in a loop. */
const FIRST_LOOK = 15_000;

/**
 * The updates of Pitrus itself (docs/adr/0058): the server reads which version is the newest, and at an administrator's
 * request has the platform run it in its place. The server that starts knows by its own version that the update is done:
 * nothing of it is kept in the tool data.
 */
@Injectable()
export class UpdateService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger("Update");
  #latest: Release | undefined;
  #checkedAt: Date | undefined;
  #checkFailed = false;
  #checking: Promise<void> | undefined;
  #run: UpdateRun | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(ProceduresService) private readonly procedures: ProceduresService,
    @Inject(UPDATE_PORTS) private readonly ports: UpdatePorts,
  ) {}

  onApplicationBootstrap(): void {
    // Built from sources, the server has no version to compare.
    if (this.#automatic()) this.#schedule(Math.min(this.config.updateCheckEvery, FIRST_LOOK));
  }

  onApplicationShutdown(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
  }

  #automatic(): boolean {
    return this.config.updateCheckEvery > 0 && this.config.version !== undefined;
  }

  #schedule(delay: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      void this.check().finally(() => {
        this.#schedule(this.config.updateCheckEvery);
      });
    }, delay);
    this.#timer.unref();
  }

  /** Reads which version is the newest. A failure is kept, and told on the page: nothing depends on it. */
  check(): Promise<void> {
    this.#checking ??= this.#look().finally(() => {
      this.#checking = undefined;
    });
    return this.#checking;
  }

  async #look(): Promise<void> {
    try {
      this.#latest = await this.ports.latest(this.outbound.rule);
      this.#checkFailed = false;
    } catch (error) {
      this.#checkFailed = true;
      this.#log.warn(`The newest version could not be read (${error instanceof Error ? error.name : "Error"}).`);
    }
    this.#checkedAt = this.clock.now();
  }

  /** The version to update to, if the newest known comes after this one. */
  offered(): Release | undefined {
    const { version } = this.config;
    return version !== undefined && this.#latest !== undefined && newer(this.#latest.version, version)
      ? this.#latest
      : undefined;
  }

  status(): UpdateStatus {
    return {
      current: this.config.version ?? null,
      latest: this.#latest ?? null,
      available: this.offered() !== undefined,
      checkedAt: this.#checkedAt?.toISOString() ?? null,
      checkFailed: this.#checkFailed,
      automatic: this.#automatic(),
      access: this.settings.platformAccess()?.mode ?? null,
      run: this.#run ?? null,
    };
  }

  /**
   * Has the platform run the version the person read, and answers once it is asked: the platform then replaces this
   * process. A version published since is refused, so that nobody installs one whose notes they did not see.
   */
  async start(actor: Actor, sessionToken: string, version: string): Promise<void> {
    const release = this.offered();
    if (release?.version !== version) throw new ApiError("update_not_available");
    const update = await this.procedures.replaceServer(sessionToken, this.ports.container, release.image);
    if (update.state !== "asked") throw new ApiError(REFUSALS[update.state]);
    this.#run = { version, state: "deploying" };
    this.audit.record("update_started", actor, { from: this.config.version ?? "", to: version });
    this.#log.log(`Asked the platform to run version ${version}.`);
    const end = (state: OwnImageEnd): void => {
      this.#run = { version, state: state === "failed" ? "failed" : "stuck" };
      this.#log.warn(`The update to version ${version} left this one running (${state}).`);
      this.audit.record("update_failed", actor, { to: version });
    };
    void update.ended.then(end, () => {
      end("late");
    });
  }
}
