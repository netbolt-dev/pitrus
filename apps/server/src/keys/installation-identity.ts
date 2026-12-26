import { randomBytes } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import { CLOCK, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { installation } from "../database/schema.js";
import { newToken } from "../tokens.js";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What tells this installation from another, made the first time it is asked for. */
@Injectable()
export class InstallationIdentity {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The identifier every sealed form and every signature is bound to. */
  id(): string {
    return this.database.transaction((tx) => this.idIn(tx));
  }

  /** The same, in a transaction under way. */
  idIn(tx: Transaction): string {
    const existing = tx.select({ id: installation.installationId }).from(installation).get();
    if (existing !== undefined) {
      return existing.id;
    }
    const installationId = randomBytes(16).toString("base64url");
    tx.insert(installation).values({ id: 1, installationId, createdAt: this.clock.now().toISOString() }).run();
    return installationId;
  }

  /** The secret the salts of the names without a password derive from (docs/adr/0057). */
  nameSecret(): string {
    return this.database.transaction((tx) => {
      this.idIn(tx);
      const existing = tx.select({ secret: installation.nameSecret }).from(installation).get()?.secret;
      if (typeof existing === "string") {
        return existing;
      }
      const secret = newToken();
      tx.update(installation).set({ nameSecret: secret }).run();
      return secret;
    });
  }
}
