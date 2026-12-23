// What a trial keeps of a Pitrus it deletes at its end: the logs of its service and its audit log, so that a failure
// is read after the service is gone. They go in the tools' folder of the git folder (src/run-lock.ts), never among
// the repository's files, every value of the test access and every secret of the run masked as in the tools' output.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Mask, maskText } from "./masking.js";
import { liveFolder } from "./run-lock.js";

/** The folder where a run keeps what Pitrus said: one per run of a trial. */
export function keptLogsFolder(run: string, folder = join(liveFolder(), "kept-logs")): string {
  return join(folder, run);
}

/** Writes each text in the folder, masked, and gives the files written. */
export function keepLogs(folder: string, texts: Readonly<Record<string, string>>, masks: readonly Mask[]): string[] {
  mkdirSync(folder, { recursive: true });
  return Object.entries(texts).map(([name, text]) => {
    const file = join(folder, name);
    writeFileSync(file, maskText(text, masks));
    return file;
  });
}
