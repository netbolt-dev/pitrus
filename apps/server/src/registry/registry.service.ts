import { Inject, Injectable } from "@nestjs/common";
import { and, asc, count, eq, inArray, ne, notInArray } from "drizzle-orm";

import { AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, procedures, protectedDatabases, restoredDatabases } from "../database/schema.js";
import type { Actor } from "../keys/keys.service.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { ApiError } from "../security/api-error.js";
import { offeredImage } from "./agent-image.js";
import { engineDisplayName } from "./engine-names.js";

/** An agent as the screens show it: whether a heartbeat address is set, never the address. */
export interface AgentSummary {
  readonly id: string;
  readonly resourceName: string;
  readonly serverName: string;
  readonly state: (typeof agents.$inferSelect)["state"];
  readonly image: string;
  /** The image it can be updated to (docs/adr/0059), if this interface installs a later version. */
  readonly updateTo: string | null;
  /** Its update under way, which the screens link to instead of offering it. */
  readonly updating: string | null;
  readonly verifyingKey: string;
  readonly heartbeatSet: boolean;
  /** The identifier of the agent's own key of the object storage, if it has one; never its secret. */
  readonly storageKey: string | null;
  readonly databases: number;
  readonly createdAt: string;
}

/** A protected database as the screens show it. */
export interface DatabaseSummary {
  readonly id: string;
  readonly name: string;
  /** Where the platform shows it, from the widest group to the narrowest; empty until Pitrus read it. */
  readonly place: readonly string[];
  /** Its host name in the platform's network, which no other database has. */
  readonly host: string;
  readonly engine: string;
  /** The name the screens show the engine by, before the version: "PostgreSQL". */
  readonly engineName: string;
  readonly version: string;
  readonly agentId: string;
  readonly serverName: string;
  readonly state: (typeof protectedDatabases.$inferSelect)["state"];
  /** Whether Pitrus can rename it: not a database Pitrus restored, which it finds by its name (docs/adr/0056). */
  readonly renamable: boolean;
  readonly createdAt: string;
  /** The activation or deactivation under way, which the screens link to while the database cannot be restored. */
  readonly procedureId: string | null;
}

/**
 * The registry of agents and protected databases (docs/adr/0027), as the screens read it. The procedures that install
 * an agent and protect a database write it; the heartbeat address of an agent and its own key of the object storage are
 * the things set here.
 */
@Injectable()
export class RegistryService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  agents(): AgentSummary[] {
    const tracked = new Map(
      this.database
        .select({ agentId: protectedDatabases.agentId, total: count() })
        .from(protectedDatabases)
        .groupBy(protectedDatabases.agentId)
        .all()
        .map((row) => [row.agentId, row.total]),
    );
    const updating = new Map(
      this.database
        .select({ agentId: procedures.agentId, id: procedures.id })
        .from(procedures)
        .where(and(eq(procedures.kind, "update-agent"), notInArray(procedures.state, ["finished", "cleaned-up"])))
        .all()
        .map((row) => [row.agentId, row.id]),
    );
    return this.database
      .select()
      .from(agents)
      .orderBy(asc(agents.serverName), asc(agents.createdAt))
      .all()
      .map((agent) => ({
        id: agent.id,
        resourceName: agent.resourceName,
        serverName: agent.serverName,
        state: agent.state,
        image: agent.image,
        updateTo: agent.state === "installed" ? (offeredImage(agent.image, this.config.agentImage) ?? null) : null,
        updating: updating.get(agent.id) ?? null,
        verifyingKey: agent.verifyingKey,
        heartbeatSet: agent.heartbeatUrl !== null,
        storageKey: agent.storageAccessKeyId,
        databases: tracked.get(agent.id) ?? 0,
        createdAt: agent.createdAt,
      }));
  }

  databases(): DatabaseSummary[] {
    const underWay = new Map(
      this.database
        .select({ databaseId: procedures.databaseId, id: procedures.id })
        .from(procedures)
        .where(
          and(
            inArray(procedures.kind, ["activate", "deactivate"]),
            notInArray(procedures.state, ["finished", "cleaned-up"]),
          ),
        )
        .orderBy(asc(procedures.createdAt))
        .all()
        .map((row) => [row.databaseId, row.id]),
    );
    const restored = new Set(
      this.database
        .select({ ref: restoredDatabases.platformRef })
        .from(restoredDatabases)
        .where(ne(restoredDatabases.state, "discarded"))
        .all()
        .map((row) => row.ref),
    );
    return this.database
      .select({
        id: protectedDatabases.id,
        platformRef: protectedDatabases.platformRef,
        name: protectedDatabases.name,
        place: protectedDatabases.place,
        host: protectedDatabases.host,
        engine: protectedDatabases.engine,
        version: protectedDatabases.version,
        agentId: protectedDatabases.agentId,
        serverName: agents.serverName,
        state: protectedDatabases.state,
        createdAt: protectedDatabases.createdAt,
      })
      .from(protectedDatabases)
      .innerJoin(agents, eq(agents.id, protectedDatabases.agentId))
      .orderBy(asc(protectedDatabases.name), asc(protectedDatabases.createdAt))
      .all()
      .map(({ platformRef, ...database }) => ({
        ...database,
        place: database.place ?? [],
        renamable: !restored.has(platformRef),
        engineName: engineDisplayName(database.engine),
        procedureId: underWay.get(database.id) ?? null,
      }));
  }

  /**
   * Sets, or clears, where an agent sends its heartbeat: an address that carries its own secret, like a webhook's
   * (docs/adr/0012), which follows the rule of the outbound addresses (docs/adr/0028) and is never sent back. The
   * agent takes it at its next redeployment, with its settings.
   */
  async setHeartbeat(actor: Actor, agentId: string, url: string | null): Promise<void> {
    const agent = this.database.select({ state: agents.state }).from(agents).where(eq(agents.id, agentId)).get();
    if (agent === undefined || agent.state === "retired") {
      throw new ApiError("agent_not_found");
    }
    if (url !== null) {
      await this.outbound.check(url);
    }
    this.database
      .update(agents)
      .set({ heartbeatUrl: url, updatedAt: this.clock.now().toISOString() })
      .where(eq(agents.id, agentId))
      .run();
    this.audit.record("heartbeat_address_changed", actor, { agentId, set: url !== null });
  }

  /**
   * Sets, or clears, the agent's own key of the object storage (docs/adr/0035): a key the person created at the
   * provider, limited to the agent's folder with the access policy Pitrus shows. Its secret is kept like the storage's
   * (docs/adr/0012) and never sent back; the agent takes the key at the next procedure on it, with its settings.
   * Without one, the agent takes the interface's key.
   */
  setStorageKey(
    actor: Actor,
    agentId: string,
    key: { readonly accessKeyId: string; readonly secretAccessKey: string } | null,
  ): void {
    const agent = this.database.select({ state: agents.state }).from(agents).where(eq(agents.id, agentId)).get();
    if (agent === undefined || agent.state === "retired") {
      throw new ApiError("agent_not_found");
    }
    this.database
      .update(agents)
      .set({
        storageAccessKeyId: key?.accessKeyId ?? null,
        storageSecretKey: key?.secretAccessKey ?? null,
        updatedAt: this.clock.now().toISOString(),
      })
      .where(eq(agents.id, agentId))
      .run();
    this.audit.record("agent_storage_key_changed", actor, { agentId, accessKeyId: key?.accessKeyId ?? null });
  }

  /** Where an agent sends its heartbeat, for the writer of its settings. */
  heartbeatAddress(agentId: string): string | undefined {
    return (
      this.database.select({ url: agents.heartbeatUrl }).from(agents).where(eq(agents.id, agentId)).get()?.url ??
      undefined
    );
  }
}
