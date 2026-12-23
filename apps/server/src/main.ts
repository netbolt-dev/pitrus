// Starts the server: reads its settings from the environment (config.ts). A setting that keeps it from running, such
// as an address over plain HTTP, is written to the log, and the server then shows why on its address until the
// setting is changed and the server started again (refusal.ts, docs/adr/0038).
import { Logger } from "@nestjs/common";

import { createApp } from "./app.js";
import { ConfigError, readConfig, readListening, readWebRoot } from "./config.js";
import { refusalApp, refusalOf } from "./refusal.js";

let config;
try {
  config = readConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  process.stderr.write(`Pitrus cannot start: ${error.message}\n`);
  const { host, port } = readListening(process.env);
  refusalApp(refusalOf(error, process.env), readWebRoot(process.env)).listen(port, host, () => {
    process.stderr.write(
      `It shows why on ${host}:${String(port)}, until the setting is changed and it starts again.\n`,
    );
  });
}
if (config !== undefined) {
  const app = await createApp(config);
  await app.listen(config.port, config.host);
  new Logger("Pitrus").log(`Listening on ${config.host}:${String(config.port)}, for ${config.origin}`);
}
