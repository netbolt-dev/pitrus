// The agent's glue to the PostgreSQL engine (docs/adr/0013, docs/adr/0017): one engine per database, with its spool
// folder on the agent's volume.

import { join } from "node:path";

import type { Engine } from "@pitrus/core";
import {
  DEFAULT_SLOT,
  ENGINE_NAME,
  localTools,
  PostgresEngine,
  type PostgresEngineOptions,
  type ToolRunner,
} from "@pitrus/engine-postgres";

import type { EngineRegistry } from "./main.js";

/** How the agent runs PostgreSQL's tools, and the engine's rhythms, which the tests shorten. */
export interface PostgresGlueOptions {
  readonly tools?: ToolRunner;
  readonly engine?: Omit<PostgresEngineOptions, "spoolPath" | "tools" | "slot">;
}

/** The PostgreSQL engine of the agent's registry, under its neutral name. */
export function postgresEngines(options: PostgresGlueOptions = {}): EngineRegistry {
  const tools = options.tools ?? localTools();
  return {
    [ENGINE_NAME]: (_database, folder): Engine =>
      new PostgresEngine({ ...options.engine, spoolPath: join(folder, "spool"), tools, slot: DEFAULT_SLOT }),
  };
}
