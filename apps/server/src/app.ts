import "reflect-metadata";

import { Logger, type LoggerService, type LogLevel } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";

import { AppModule } from "./app.module.js";
import { type Clock, systemClock } from "./clock.js";
import type { Config } from "./config.js";
import type { ProcedurePorts } from "./procedures/ports.js";
import { configureHttp } from "./http.js";
import { type Resolver, systemResolver } from "./outbound/outbound-addresses.js";
import type { MonitoringPorts } from "./monitoring/monitoring.ports.js";
import { parseTrustProxy, TrustedProxies } from "./security/trusted-proxies.js";
import type { UpdatePorts } from "./update/ports.js";

export interface AppOptions {
  readonly clock?: Clock;
  readonly logger?: false | LoggerService | LogLevel[];
  /** How names are resolved when an address is saved; the system's resolver by default. For tests. */
  readonly resolver?: Resolver;
  /** How the names of trusted proxies are resolved; the system's resolver by default. For tests. */
  readonly proxyResolver?: Resolver;
  /** The platform, the engine and the storage the procedures go through; the adapters of v1 by default. For tests. */
  readonly ports?: ProcedurePorts;
  /** What the monitoring reaches outside: the storage, the alert channel, the engines. Real by default. */
  readonly monitoring?: MonitoringPorts;
  /** Where the versions of Pitrus are read, and the container it runs in. Real by default. For tests. */
  readonly updates?: UpdatePorts;
}

/** The application, configured but not listening yet. */
export async function createApp(config: Config, options: AppOptions = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot(
      config,
      options.clock ?? systemClock,
      options.resolver,
      options.ports,
      options.monitoring,
      options.updates,
    ),
    // The body as received (rawBody): a browser that remembers the keys signs it (docs/adr/0054).
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- NestJS types its options as a class, and documents them as a plain object.
    { logger: options.logger ?? ["log", "warn", "error", "fatal"], rawBody: true },
  );
  const proxies = new TrustedProxies(
    parseTrustProxy(config.trustProxy),
    options.proxyResolver ?? systemResolver,
    (message) => {
      new Logger("TrustedProxies").warn(message);
    },
  );
  await proxies.start();
  app.getHttpServer().once("close", () => {
    proxies.stop();
  });
  configureHttp(app, config, proxies);
  app.enableShutdownHooks();
  if (config.clearOutboundHosts.length > 0) {
    // For development only (docs/adr/0034): said at each start, as the interface says it on every page.
    new Logger("Pitrus").warn(
      `PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS is set: Pitrus calls ${config.clearOutboundHosts.join(", ")} over plain ` +
        "http, although public. For development only, never in production.",
    );
  }
  return app;
}
