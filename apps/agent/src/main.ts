// Starts the agent from its environment: reads the settings, reaches the bucket, runs until the platform stops the
// container (SIGTERM), then writes the waiting index parts and a last state before it exits.

import { join } from "node:path";

import type { Engine } from "@pitrus/core";
import { S3ObjectStorage } from "@pitrus/storage-s3";

import { Agent, type SupervisorTiming } from "./agent.js";
import { errorText, Logger } from "./log.js";
import { type DatabaseSettings, readSettings, SettingsError } from "./settings.js";

/** The engines this agent runs, by their neutral name, each made for one database with its own folder. */
export type EngineRegistry = Readonly<Record<string, (database: DatabaseSettings, folder: string) => Engine>>;

/** Runs the agent; resolves with the exit code. */
export async function main(
  environment: Readonly<Record<string, string | undefined>>,
  engines: EngineRegistry,
  sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  /** Shorter rhythms, for the integration tests only. */
  timing?: Partial<SupervisorTiming>,
): Promise<number> {
  let settings;
  try {
    settings = readSettings(environment, Object.keys(engines));
  } catch (error) {
    // The settings' problems name variables, never values.
    new Logger(sink).error(error instanceof SettingsError ? error.message : "The settings could not be read.");
    return 2;
  }
  const log = new Logger(sink, settings.secrets);
  const { storage: s3 } = settings;
  const storage = new S3ObjectStorage({
    endpoint: s3.endpoint,
    region: s3.region,
    bucket: s3.bucket,
    prefix: s3.prefix,
    accessKey: s3.accessKey,
    secretKey: s3.secretKey,
    pathStyle: s3.pathStyle,
  });
  const made = new Map<string, Engine>();
  const engineFor = (database: DatabaseSettings): Engine => {
    let engine = made.get(database.id);
    if (engine === undefined) {
      const make = engines[database.engine];
      if (make === undefined) throw new Error("The database's engine is not one this agent runs.");
      engine = make(database, join(settings.dataPath, "engines", database.id));
      made.set(database.id, engine);
    }
    return engine;
  };
  const agent = new Agent({
    settings,
    storage,
    engineFor,
    log,
    ...(timing === undefined ? {} : { timing }),
  });
  const stop = (): void => {
    log.info("Stopping");
    void agent.stop();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    await agent.start();
    return 0;
  } catch (error) {
    log.error("The agent failed", { error: errorText(error) });
    return 1;
  }
}
