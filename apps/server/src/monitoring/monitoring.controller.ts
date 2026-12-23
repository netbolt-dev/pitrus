import { Controller, Get, HttpCode, Inject, Post, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { type Alert, alertKey, type RestoreWindow } from "@pitrus/core";

import { WithoutConfirmation } from "../keys/confirmations.js";
import { engineDisplayName } from "../registry/engine-names.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { SettingsService } from "../settings/settings.service.js";
import { type MonitoringSnapshot, MonitoringService } from "./monitoring.service.js";

function iso(date: Date | undefined): string | null {
  return date === undefined ? null : date.toISOString();
}

function windowOf(window: RestoreWindow | undefined) {
  return window === undefined
    ? null
    : window.ranges.map((range) => ({ start: range.start.toISOString(), end: range.end.toISOString() }));
}

function alertOf(alert: Alert, since: MonitoringSnapshot["since"]) {
  return {
    kind: alert.kind,
    agent: alert.agent ?? null,
    database: alert.database ?? null,
    since: iso(since[alertKey(alert)] ?? alert.time),
  };
}

/** The monitoring as the screens show it: every time in UTC, which the interface shows in local time. */
function view(snapshot: MonitoringSnapshot, alertChannelSet: boolean) {
  const { watch, readiness } = snapshot;
  return {
    status: snapshot.status,
    missing: snapshot.missing,
    checkedAt: iso(snapshot.checkedAt),
    attemptedAt: iso(snapshot.attemptedAt),
    alertChannelSet,
    agents: (watch?.agents ?? []).map((agent) => ({
      agent: agent.agent,
      stateWritten: iso(agent.stateWritten),
      lastChange: agent.lastChange.toISOString(),
      silent: agent.silent,
      databases: agent.databases.map((database) => ({
        database: database.database,
        databaseName: database.databaseName ?? null,
        // The engine by the name the screens show it, as the registry gives it (src/registry/engine-names.ts).
        engine:
          database.engine === undefined ? null : { ...database.engine, name: engineDisplayName(database.engine.name) },
        chains: database.chains,
        window: windowOf(database.window),
        latestFullBackup: iso(database.latestFullBackup),
        fullBackups: database.fullBackups.map((date) => date.toISOString()),
        fullBackupExpected: iso(database.fullBackupExpected),
        lastUpload: iso(database.lastUpload),
        uploadLagSeconds: database.uploadLagSeconds ?? null,
        retainedLogBytes: database.retainedLogBytes ?? null,
        released: database.released,
        warnings: database.warnings,
        restore: readiness[`${agent.agent}/${database.database}`] ?? null,
      })),
    })),
    issues: (watch?.issues ?? []).map((issue) => ({ kind: issue.kind, key: issue.key })),
    alerts: snapshot.alerts.map((alert) => alertOf(alert, snapshot.since)),
  };
}

/** What the monitoring found at its last round, and a round on demand. */
@Controller("api/monitoring")
@UseGuards(SignedInGuard)
export class MonitoringController {
  constructor(
    @Inject(MonitoringService) private readonly monitoring: MonitoringService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  @Get()
  read() {
    return view(this.monitoring.snapshot(), this.settings.alertChannel() !== undefined);
  }

  /** Reads the repository now. A few times a minute at most: a round lists the whole bucket. */
  @Post("check")
  @WithoutConfirmation("reads the repository now: it changes no setting and no key")
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async check() {
    return view(await this.monitoring.check(), this.settings.alertChannel() !== undefined);
  }
}
