import { type DynamicModule, Global, Module } from "@nestjs/common";

import { CLOCK, type Clock } from "./clock.js";
import type { Config } from "./config.js";

export const CONFIG = Symbol("Config");

/** The settings and the clock, given to every module. */
@Global()
@Module({})
export class ConfigModule {
  static forRoot(config: Config, clock: Clock): DynamicModule {
    return {
      module: ConfigModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: CLOCK, useValue: clock },
      ],
      exports: [CONFIG, CLOCK],
    };
  }
}
