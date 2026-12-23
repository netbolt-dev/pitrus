// The remote server a trial puts its databases, its agent and its jobs on: `PITRUS_LIVE_SERVER`, the name of a server
// attached to the test Dokploy (ADR 0014, remote servers), or the panel's own server without it. S13 runs on one.

import type { LiveClient } from "./access.js";
import { isRecord, type Json, record, records, text } from "./dokploy.js";
import type { KnownSecret } from "./secrets.js";

/** The name `PITRUS_LIVE_SERVER` gives, or `undefined` for the panel's own server. */
export function liveServerName(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const name = environment.PITRUS_LIVE_SERVER?.trim();
  return name === undefined || name === "" ? undefined : name;
}

/**
 * Refuses a service bound for Dokploy's own server while `PITRUS_LIVE_SERVER` names another. Every service a tool
 * deploys follows that variable; a tool that cannot fails at its first service instead of using the panel, where the
 * images built on that server are not either. Every creation of a service by the tools goes through here.
 */
export function requireLiveServer(
  serverId: string | undefined,
  what: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (serverId === undefined && liveServerName(environment) !== undefined) {
    throw new Error(
      `${what} would go on Dokploy's own server while PITRUS_LIVE_SERVER names another: every service a tool deploys ` +
        "follows that variable.",
    );
  }
}

/**
 * The `serverId` of the one deploy server of a name, among the rows of `server.all`: a build server runs no service.
 * Fails on none, on two, and on a server Dokploy does not show as active.
 */
export function pickServer(servers: readonly Json[], name: string): string {
  const found = servers.filter((server) => server.name === name && server.serverType !== "build");
  if (found.length !== 1) {
    throw new Error(`PITRUS_LIVE_SERVER names ${String(found.length)} deploy servers of the test Dokploy, not one.`);
  }
  const [server] = found;
  if (server === undefined) throw new Error("No server.");
  if (server.serverStatus !== undefined && server.serverStatus !== "active") {
    throw new Error("The server PITRUS_LIVE_SERVER names is not active in Dokploy.");
  }
  return text(server, "serverId");
}

/**
 * The trial's remote server, or `undefined` for the panel's own: found by its name with the owner's key, since Dokploy
 * refuses `server.all` to a member, then looked for in what the member sees of the servers (`server.withSSHKey`),
 * which the adapter reads to look for the containers a deletion left.
 */
export async function liveServer(
  owner: LiveClient,
  member: LiveClient,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string | undefined> {
  const name = liveServerName(environment);
  if (name === undefined) return undefined;
  const serverId = pickServer(records(await owner.get("server.all", {})), name);
  const seen = records(await member.get("server.withSSHKey", {})).some((server) => server.serverId === serverId);
  if (!seen) throw new Error("The member does not see the server PITRUS_LIVE_SERVER names (server.withSSHKey).");
  return serverId;
}

/**
 * What Dokploy holds of a remote server that no output of Pitrus may show: the token of its monitoring agent
 * (`agentConfig`, since Dokploy v0.31.13) and its address, from the server's row, to search for, never to print.
 */
export function serverSecrets(server: Json): KnownSecret[] {
  const agent = isRecord(server.agentConfig) ? server.agentConfig : {};
  const found: KnownSecret[] = [];
  if (typeof agent.token === "string" && agent.token !== "") {
    found.push({ what: "the remote server's monitoring token", value: agent.token });
  }
  if (typeof server.ipAddress === "string" && server.ipAddress !== "") {
    found.push({ what: "the remote server's address", value: server.ipAddress });
  }
  return found;
}

/**
 * The secrets of a remote server (`serverSecrets`), read with the owner's key: from the row `postgres.one` gives with
 * a database of that server, the very row the adapter reads. `server.one` and `server.all`, refused to a member, leave
 * the monitoring's settings out since Dokploy v0.31.13.
 */
export async function readServerSecrets(
  owner: LiveClient,
  serverId: string,
  postgresId: string,
): Promise<KnownSecret[]> {
  const database = record(await owner.get("postgres.one", { postgresId }), "database");
  const server = isRecord(database.server) ? database.server : {};
  if (server.serverId !== serverId) {
    throw new Error("The database whose server's secrets are read is not on that server.");
  }
  return serverSecrets(server);
}
