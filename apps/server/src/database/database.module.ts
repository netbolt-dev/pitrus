import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";

import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import { keepBeforeUpgrade } from "../tool-backup/tool-data-file.js";
import { openDatabase, type Database } from "./database.js";

export const DATABASE = Symbol("Database");

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [CONFIG],
      // The tool data as it was before an upgrade is kept for a tool backup first (docs/adr/0032).
      useFactory: (config: Config) => {
        keepBeforeUpgrade(config.databasePath);
        return openDatabase(config.databasePath);
      },
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  onApplicationShutdown(): void {
    this.database.$client.close();
  }
}
