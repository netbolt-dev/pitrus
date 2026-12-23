// How the adapter names and marks what it creates on Dokploy, and how it writes the references it hands the core
// (docs/adr/0014-dokploy-adapter.md).

import {
  type DatabaseRef,
  databaseRef,
  derivedResourceName,
  type ResourceName,
  type ServerRef,
  serverRef,
} from "@pitrus/core";

/**
 * The mark of Pitrus: the start of the description of every service it creates. A service with a Pitrus name but
 * without it blocks a step instead of being taken over.
 */
export const CREATED_MARK = "Created by Pitrus.";

/**
 * Added to the description of a database Pitrus created, before its first start: from then on its data volume is
 * never empty, even while the database is stopped.
 */
export const STARTED_MARK = "Started by Pitrus.";

/**
 * Added to the description of a database Pitrus created once the wipe job emptied its data volume, before it deletes
 * the database: a resumed deletion does not empty it again.
 */
export const EMPTIED_MARK = "Emptied by Pitrus.";

/**
 * Added to the description of a database Pitrus created by the call that gives it the original's settings: a setting
 * that differs afterwards is one Dokploy did not keep, reported rather than asked for again.
 */
export const SETTINGS_MARK = "Settings copied by Pitrus.";

/**
 * Added to the description of a job's compose service before Pitrus asks Dokploy to deploy it: Dokploy queues the
 * deployment, and a resumed step that finds the mark but no deployment yet waits for it rather than deploying again,
 * which would run the job's tasks twice.
 */
export const DEPLOYED_MARK = "Deployed by Pitrus.";

/**
 * The start of the name Dokploy keeps a file Pitrus mounts under (`filePath`): a file mounted at the same path without
 * it is the user's, which Pitrus never changes nor removes.
 */
export const FILE_MARK = "pitrus-";

/** Whether a service's description carries the mark of Pitrus. */
export function createdByPitrus(description: string | undefined): boolean {
  return description?.startsWith(CREATED_MARK) === true;
}

/** Whether a database Pitrus created was ever started by it. */
export function startedByPitrus(description: string | undefined): boolean {
  return createdByPitrus(description) && description?.includes(STARTED_MARK) === true;
}

/** Whether the data volume of a database Pitrus created was emptied by it. */
export function emptiedByPitrus(description: string | undefined): boolean {
  return createdByPitrus(description) && description?.includes(EMPTIED_MARK) === true;
}

/** Whether Pitrus gave a database it created the settings of its original. */
export function settingsCopiedByPitrus(description: string | undefined): boolean {
  return createdByPitrus(description) && description?.includes(SETTINGS_MARK) === true;
}

/** Whether Pitrus asked Dokploy to deploy a job's compose service. */
export function deployedByPitrus(description: string | undefined): boolean {
  return createdByPitrus(description) && description?.includes(DEPLOYED_MARK) === true;
}

/** The name Dokploy keeps a file Pitrus mounts under, from the path it is mounted at. */
export function filePathFor(mountPath: string): string {
  return `${FILE_MARK}${mountPath.replace(/^\/+/u, "").replace(/[^A-Za-z0-9._-]+/gu, "-")}`;
}

/** Whether a mounted file is one Pitrus mounted. */
export function mountedByPitrus(filePath: string | undefined): boolean {
  return filePath?.startsWith(FILE_MARK) === true;
}

/**
 * Dokploy appends `-` and 6 characters to the `appName` it is given (`buildAppName`), and Docker refuses a service
 * name longer than 63 characters: the `appName` the adapter gives is the name, cut to 56 characters.
 */
export const APP_NAME_LENGTH = 56;

/** The words of the services the adapter names after another: a database's wipe job, a job's volume helper. */
export type DerivedWord = "wipe" | "volume";

/**
 * Whether a name leaves room for a derived one: within a resource name's 63 characters, and with an `appName` of its
 * own, never the one of the service it is named after, cut to the same {@link APP_NAME_LENGTH}, which the search for
 * the containers a deletion left would take for it. The core leaves that room in the names of its procedures.
 */
export function fitsDerived(base: string, word: DerivedWord): boolean {
  const derived = `${base}--${word}`;
  return derived.length <= 63 && appNameFor(derived) !== appNameFor(base);
}

/** The name of a service named after another, `<name>--<word>` (`derivedResourceName`). */
export function derivedName(base: string, word: DerivedWord): ResourceName {
  if (!fitsDerived(base, word)) {
    throw new Error(`The name is too long to leave room for "--${word}".`);
  }
  return derivedResourceName(base as ResourceName, word);
}

/** Dokploy's overlay network, which its services join to reach one another by their `appName`. */
export const PLATFORM_NETWORK = "dokploy-network";

/** The `appName` given to Dokploy for a name. */
export function appNameFor(name: string): string {
  return name
    .slice(0, APP_NAME_LENGTH)
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/-+$/u, "");
}

const POSTGRES_PREFIX = "postgres:";

/** The reference of a Dokploy PostgreSQL service. */
export function postgresRef(postgresId: string): DatabaseRef {
  return databaseRef(`${POSTGRES_PREFIX}${postgresId}`);
}

/** The `postgresId` of a reference, or `undefined` if it is not one of a PostgreSQL service. */
export function postgresIdOf(ref: DatabaseRef): string | undefined {
  return ref.startsWith(POSTGRES_PREFIX) ? ref.slice(POSTGRES_PREFIX.length) : undefined;
}

/** The reference of the server that runs Dokploy itself, which Dokploy leaves without a `serverId`. */
export const PANEL_SERVER: ServerRef = serverRef("dokploy-panel");

/** The reference of a server from a `serverId`, or the panel's server without one. */
export function serverRefOf(serverId: string | undefined): ServerRef {
  return serverId === undefined ? PANEL_SERVER : serverRef(serverId);
}

const NAMED_PREFIX = "name:";

/**
 * The reference of a server the person names in manual mode, as Dokploy shows it (on a database's page, in the
 * dialogs that create a service): the panel's own server when the name is empty, else `name:<name>`, which no
 * `serverId` looks like. Dokploy's names are neither unique nor fixed: the core matches it with a `serverId` only
 * when the name points at one server (docs/adr/0027).
 */
export function serverRefShown(name: string): ServerRef {
  const text = name.trim();
  return text === "" ? PANEL_SERVER : serverRef(`${NAMED_PREFIX}${text}`);
}

/** The name inside a reference {@link serverRefShown} formed, else `undefined`. */
export function serverNameIn(server: ServerRef): string | undefined {
  return server.startsWith(NAMED_PREFIX) ? server.slice(NAMED_PREFIX.length) : undefined;
}

/**
 * The `serverId` to give Dokploy for a server, or `undefined` for the panel's own. A server known by its name only
 * is refused: Dokploy would take the name for an identifier.
 */
export function serverIdOf(server: ServerRef): string | undefined {
  if (serverNameIn(server) !== undefined) {
    throw new Error("A server known by its name only is not matched with Dokploy's server yet.");
  }
  return server === PANEL_SERVER ? undefined : server;
}

/**
 * A `postgresId` as Dokploy shows it, at the end of the address of the database's page: a `nanoid()` of 21 characters.
 * The `appName` the page shows under its title is longer, and refused: it would give the database another reference,
 * and so a second protection.
 */
const POSTGRES_ID = /^[A-Za-z0-9_-]{21}$/u;
const POSTGRES_PAGE = /\/services\/postgres\/([^/?#\s]+)\/?(?:[?#].*)?$/u;

/**
 * The reference of a database from what the person copies of Dokploy's screens: its `postgresId`, which the address
 * of the database's page ends with, or that whole address. The same reference {@link postgresRef} gives the listing.
 */
export function databaseRefShown(identifier: string): DatabaseRef | undefined {
  const text = identifier.trim();
  const id = POSTGRES_PAGE.exec(text)?.[1] ?? text;
  return POSTGRES_ID.test(id) ? postgresRef(id) : undefined;
}
