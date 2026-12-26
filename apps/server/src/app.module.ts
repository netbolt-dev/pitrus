import { type DynamicModule, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";

import {
  AccountController,
  AccountsController,
  InvitationsController,
  SessionController,
  SetupController,
  StatusController,
} from "./accounts/accounts.controller.js";
import { AccountsService } from "./accounts/accounts.service.js";
import { CeremoniesService } from "./accounts/ceremonies.service.js";
import { PasswordAttempts } from "./accounts/password-attempts.js";
import { PasswordsService } from "./accounts/passwords.service.js";
import { WebAuthnService } from "./accounts/webauthn.service.js";
import { AuditLogController } from "./audit/audit-log.controller.js";
import { AuditLogService } from "./audit/audit-log.service.js";
import type { Clock } from "./clock.js";
import { ConfigModule } from "./config.module.js";
import type { Config } from "./config.js";
import { DatabaseModule } from "./database/database.module.js";
import { InstallationController, KeysController, PlatformKeyController } from "./keys/keys.controller.js";
import { Confirmations } from "./keys/confirmations.js";
import { KeyOpeningPolicy } from "./keys/key-opening-policy.js";
import { InstallationIdentity } from "./keys/installation-identity.js";
import { KeysService } from "./keys/keys.service.js";
import { MonitoringController } from "./monitoring/monitoring.controller.js";
import { defaultMonitoringPorts, MONITORING_PORTS, type MonitoringPorts } from "./monitoring/monitoring.ports.js";
import { RetentionController } from "./retention/retention.controller.js";
import { RetentionService } from "./retention/retention.service.js";
import { MonitoringService } from "./monitoring/monitoring.service.js";
import { PlatformKeyHolder } from "./keys/platform-key-holder.js";
import { OutboundAddresses, RESOLVER, type Resolver, systemResolver } from "./outbound/outbound-addresses.js";
import { PROCEDURE_PORTS, type ProcedurePorts, productionPorts } from "./procedures/ports.js";
import { ProceduresController } from "./procedures/procedures.controller.js";
import { ProceduresService } from "./procedures/procedures.service.js";
import { SessionSecrets } from "./procedures/session-secrets.js";
import { RegistryController } from "./registry/registry.controller.js";
import { RegistryService } from "./registry/registry.service.js";
import { BrowserProofs } from "./security/browser-proof.js";
import { SessionsService } from "./security/sessions.service.js";
import { SignedInGuard } from "./security/signed-in.guard.js";
import { SettingsController } from "./settings/settings.controller.js";
import { SettingsService } from "./settings/settings.service.js";
import { SettingsTrials } from "./settings/settings-trials.js";
import { RestoreService } from "./tool-backup/restore.service.js";
import { RestoreController, ToolBackupController } from "./tool-backup/tool-backup.controller.js";
import { ToolBackupService } from "./tool-backup/tool-backup.service.js";
import { productionUpdatePorts, UPDATE_PORTS, type UpdatePorts } from "./update/ports.js";
import { UpdateController } from "./update/update.controller.js";
import { UpdateService } from "./update/update.service.js";

@Module({})
export class AppModule {
  static forRoot(
    config: Config,
    clock: Clock,
    resolver: Resolver = systemResolver,
    ports: ProcedurePorts = productionPorts(config.creationLock),
    monitoring?: MonitoringPorts,
    updates: UpdatePorts = productionUpdatePorts(),
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config, clock),
        DatabaseModule,
        // Every route: 300 requests a minute from one address. Routes that try a secret lower it (accounts.controller.ts).
        ThrottlerModule.forRoot({ throttlers: [{ name: "default", ttl: 60_000, limit: 300 }] }),
      ],
      controllers: [
        StatusController,
        SetupController,
        InvitationsController,
        SessionController,
        AccountController,
        AccountsController,
        AuditLogController,
        InstallationController,
        KeysController,
        PlatformKeyController,
        SettingsController,
        RegistryController,
        ProceduresController,
        MonitoringController,
        RetentionController,
        ToolBackupController,
        RestoreController,
        UpdateController,
      ],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        AccountsService,
        CeremoniesService,
        PasswordsService,
        PasswordAttempts,
        WebAuthnService,
        SessionsService,
        KeyOpeningPolicy,
        BrowserProofs,
        SignedInGuard,
        AuditLogService,
        Confirmations,
        InstallationIdentity,
        KeysService,
        PlatformKeyHolder,
        SettingsService,
        SettingsTrials,
        { provide: RESOLVER, useValue: resolver },
        OutboundAddresses,
        RegistryService,
        SessionSecrets,
        { provide: PROCEDURE_PORTS, useValue: ports },
        ProceduresService,
        { provide: MONITORING_PORTS, useFactory: () => monitoring ?? defaultMonitoringPorts() },
        RetentionService,
        MonitoringService,
        ToolBackupService,
        RestoreService,
        { provide: UPDATE_PORTS, useValue: updates },
        UpdateService,
      ],
    };
  }
}
