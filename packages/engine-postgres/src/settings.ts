// The settings and the access rule a protected database runs with (docs/adr/0013-postgresql-engine.md), and how they
// are written for each channel of a platform.

import type { DatabaseFile, RenderedSettings, SettingsChannel, StartupSetting } from "@pitrus/core";

import { FIRST_INCREMENTAL_MAJOR } from "./versions.js";

/** Where the access rule of a protected database is mounted, unless the engine is told otherwise. */
export const DEFAULT_HBA_PATH = "/etc/pitrus/pg_hba.conf";

/** How much log a database keeps for the agent at most, unless the engine is told otherwise. */
export const DEFAULT_MAX_SLOT_WAL_KEEP_SIZE = "2GB";

/** The name of the replication slot of the agent, in every protected database. */
export const DEFAULT_SLOT = "pitrus";

// An unquoted identifier of PostgreSQL, which needs no quoting in pg_hba.conf either.
const ROLE = /^[a-z_][a-z0-9_]{0,62}$/u;
const SETTING_NAME = /^[a-z_][a-z0-9_.]*$/u;

/**
 * Checks a role name the engine writes into scripts and into the access rule.
 *
 * @throws If it is not a lower-case identifier of at most 63 characters.
 */
export function checkRoleName(role: string): string {
  if (!ROLE.test(role)) {
    throw new Error("A role of Pitrus is a lower-case identifier of at most 63 characters.");
  }
  return role;
}

/**
 * The access rule. First the agent's role: replication, and an ordinary session to the database `postgres` for the
 * server's clock, both from the networks the database's container is on (`samenet`), so that the platform's network
 * needs no address; anything else it asks is rejected, before the general rules. Then the rules of the official image.
 */
export function accessRule(role: string): string {
  checkRoleName(role);
  const name = role.padEnd(12);
  return [
    "# Pitrus's agent: replication and the database postgres from the container's networks, nothing else.",
    `host    replication  ${name} samenet       scram-sha-256`,
    `host    postgres     ${name} samenet       scram-sha-256`,
    `host    all          ${name} all           reject`,
    `host    replication  ${name} all           reject`,
    `local   all          ${name}               reject`,
    `local   replication  ${name}               reject`,
    "# The rules of the official PostgreSQL image.",
    "local   all          all                     trust",
    "host    all          all          127.0.0.1/32  trust",
    "host    all          all          ::1/128       trust",
    "local   replication  all                     trust",
    "host    all          all          all           scram-sha-256",
    "",
  ].join("\n");
}

/** What activation sets, for a major version. */
export function activationSettings(major: number, hbaPath: string, maxSlotWalKeepSize: string): StartupSetting[] {
  return [
    { name: "hba_file", value: hbaPath },
    { name: "max_slot_wal_keep_size", value: maxSlotWalKeepSize },
    ...(major >= FIRST_INCREMENTAL_MAJOR ? [{ name: "summarize_wal", value: "on" }] : []),
  ];
}

/** The files activation mounts. */
export function activationFiles(role: string, hbaPath: string): DatabaseFile[] {
  return [{ path: hbaPath, content: accessRule(role) }];
}

function checkSetting(setting: StartupSetting): void {
  if (!SETTING_NAME.test(setting.name)) {
    throw new Error(`${setting.name} is not the name of a setting of PostgreSQL.`);
  }
  if (/[\n\r\0]/u.test(setting.value)) {
    throw new Error(`The value of ${setting.name} holds a line break.`);
  }
}

/**
 * Writes start-up settings: `-c name=value` arguments, as `postgres` takes them, or the lines of a configuration
 * file, values quoted.
 */
export function renderSettings(settings: readonly StartupSetting[], channel: SettingsChannel): RenderedSettings {
  for (const setting of settings) checkSetting(setting);
  if (channel === "arguments") {
    return { channel, arguments: settings.flatMap(({ name, value }) => ["-c", `${name}=${value}`]) };
  }
  return { channel, lines: settings.map(({ name, value }) => `${name} = '${value.replaceAll("'", "''")}'`) };
}

/** Checks settings before they are written into a task's variables. */
export function checkSettings(settings: readonly StartupSetting[]): void {
  for (const setting of settings) checkSetting(setting);
}
