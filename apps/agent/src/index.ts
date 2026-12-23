#!/usr/bin/env node
// The agent's program: `pitrus-agent [command]`, with its settings in its environment (docs/adr/0017). Without a
// command, or with `run`, it runs the agent. `restore-fetch` is the task of a restore job that downloads what the
// restore reads (docs/adr/0021); the image names the program `pitrus-agent` in its PATH.

import { type EngineRegistry, main } from "./main.js";
import { postgresEngines } from "./postgres.js";
import { restoreFetch } from "./restore-fetch.js";

/** The engines this agent runs, with the client tools of PostgreSQL 19 found in the PATH. */
const ENGINES: EngineRegistry = { ...postgresEngines() };

const COMMANDS: Readonly<Record<string, () => Promise<number>>> = {
  run: () => main(process.env, ENGINES),
  "restore-fetch": () => restoreFetch(process.env),
};

const name = process.argv[2] ?? "run";
const command = COMMANDS[name];
if (command === undefined) {
  process.stderr.write(`Unknown command. Commands: ${Object.keys(COMMANDS).join(", ")}.\n`);
  process.exitCode = 2;
} else {
  process.exitCode = await command();
}
