// The start-up of a PostgreSQL database as Dokploy runs it, for the engine to read (`DatabaseDetails.startup`), and
// the fields a copy is given for the start-up the engine derives from it (`create-database`): Dokploy gives the
// service `Command: command.split(" ")` in place of the image's entry point when the field holds a command, `Args:
// args`, and the variables of its `env` field (docs/adr/0021).

import type { RenderedSettings, StartupVariable } from "@pitrus/core";
import { Secret } from "@pitrus/core";
import dotenv from "dotenv";

import type { PostgresService } from "./resources.js";

/** The start of a value Dokploy encrypted and could not decrypt (`isEncrypted`). */
const ENCRYPTED = "enc:v1:";

const UNRESOLVED =
  "The original database's environment refers to a variable of Dokploy that Pitrus cannot resolve: a reference to " +
  "its vault, a value Dokploy could not decrypt, or a variable of the project, of the environment or of the " +
  "database that does not exist. Dokploy cannot start it as it is, nor a copy of it.";

/** What the environment of a database holds for its container, or why Pitrus cannot tell. */
type Resolved = { readonly variables: ReadonlyMap<string, string> } | { readonly unread: string };

/**
 * The variables Dokploy gives a database's container (`prepareEnvironmentVariables` of Dokploy v0.31.12, which the
 * adapter supports): each text parsed by dotenv 16.4.5, the release Dokploy uses, so that a carriage return ends a
 * line, a value without quotes ends at any `#`, and a later line of a name wins; then, in each value of the database,
 * `${{project.NAME}}`, `${{environment.NAME}}`, then `${{NAME}}` of the database's own, in this order. Where Dokploy
 * would fail the deployment (a reference to its vault or to a variable that does not exist, a value it could not
 * decrypt), and where a reference names no variable of its own, Pitrus cannot tell.
 */
export function dokployVariables(service: string, project: string, environment: string): Resolved {
  for (const source of [service, project, environment]) {
    if (source.includes("${{vault.") || source.split("\n").some((line) => line.trim().startsWith(ENCRYPTED))) {
      return { unread: UNRESOLVED };
    }
  }
  const projectVariables = dotenv.parse(project);
  const environmentVariables = dotenv.parse(environment);
  const serviceVariables = dotenv.parse(service);
  const missing: string[] = [];
  const lookUp =
    (variables: Record<string, string>) =>
    (_match: string, name: string): string => {
      if (Object.hasOwn(variables, name)) return variables[name] ?? "";
      missing.push(name);
      return "";
    };
  const variables = new Map<string, string>();
  for (const [name, value] of Object.entries(serviceVariables)) {
    const resolved = value
      .replace(/\$\{\{project\.(.*?)\}\}/gu, lookUp(projectVariables))
      .replace(/\$\{\{environment\.(.*?)\}\}/gu, lookUp(environmentVariables))
      .replace(/\$\{\{(.*?)\}\}/gu, lookUp(serviceVariables));
    variables.set(name, resolved);
  }
  return missing.length > 0 ? { unread: UNRESOLVED } : { variables };
}

/**
 * The text Dokploy gives dotenv for a database's container: its main database, user and password, then its `env`
 * field (`buildPostgres`). Without the password, which the key may not read, its line is left out: a reference to it
 * then stays unresolved.
 */
function serviceText(database: PostgresService, env: string): string {
  const password = database.databasePassword?.reveal();
  const defaults = [
    `POSTGRES_DB="${database.databaseName}"`,
    `POSTGRES_USER="${database.databaseUser}"`,
    ...(password === undefined ? [] : [`POSTGRES_PASSWORD="${password}"`]),
  ].join("\n");
  return env === "" ? defaults : `${defaults}\n${env}`;
}

/** The variables Dokploy gives the container of a database whose `env` field is the one given. */
function resolvedFor(database: PostgresService, env: string): Resolved {
  return dokployVariables(
    serviceText(database, env),
    database.sharedVariables.project.reveal(),
    database.sharedVariables.environment.reveal(),
  );
}

function rawText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The command Dokploy runs in place of the image's entry point: none when the field is empty. */
function commandOf(database: PostgresService): string[] | undefined {
  const command = rawText(database.raw.command);
  return command === undefined || command === "" ? undefined : command.split(" ");
}

/**
 * The start-up of a database as Dokploy runs it: its command, its arguments and the variables its container gets, its
 * own and Dokploy's, as Dokploy resolves them. Where Pitrus cannot tell them, a single variable says why.
 */
export function reportedStartup(database: PostgresService): RenderedSettings {
  const command = commandOf(database);
  const resolved = resolvedFor(database, rawText(database.raw.env) ?? "");
  const environment: StartupVariable[] =
    "unread" in resolved
      ? [{ name: "", value: Secret.of(""), unread: resolved.unread }]
      : [...resolved.variables].map(([name, value]) => ({ name, value: Secret.of(value) }));
  return {
    channel: "arguments",
    ...(command === undefined ? {} : { command }),
    arguments: [...database.args],
    ...(environment.length === 0 ? {} : { environment }),
  };
}

/** The lines of a text as dotenv splits them: at a line feed, a carriage return, or both. */
function linesOf(text: string): string[] {
  return text.split(/\r\n?|\n/u);
}

function sameVariables(left: ReadonlyMap<string, string>, right: readonly StartupVariable[]): boolean {
  return left.size === right.length && right.every((variable) => left.get(variable.name) === variable.value.reveal());
}

/**
 * The `command`, `args` and `env` fields a copy of a database is given for a start-up derived from the database's:
 * the original's fields as they are where the start-up keeps them, its command joined back as Dokploy splits it, and
 * its `env` without the lines that set the variables the start-up leaves out. The copy has the original's main
 * database, user and password: the `env` written is checked to give its container exactly the start-up's variables,
 * as Dokploy resolves them.
 *
 * @throws If the start-up is not in the arguments channel, or its variables are not those the original's `env` gives
 *   without some of its lines: a derived start-up only leaves variables out.
 */
export function storedStartup(
  original: PostgresService,
  startup: RenderedSettings,
): { command: unknown; args: string[]; env: unknown } {
  if (startup.channel !== "arguments") {
    throw new Error("Dokploy starts a database with arguments, not with a configuration file.");
  }
  const joined = startup.command?.join(" ");
  const command = joined === undefined || joined === rawText(original.raw.command) ? original.raw.command : joined;
  const wanted = startup.environment ?? [];
  const originalText = rawText(original.raw.env) ?? "";
  const kept = new Set(wanted.map((variable) => variable.name));
  const reported = resolvedFor(original, originalText);
  const leftOut = new Set("unread" in reported ? [] : [...reported.variables.keys()].filter((name) => !kept.has(name)));
  const lines = linesOf(originalText);
  const left = lines.filter((line) => !Object.keys(dotenv.parse(line)).some((name) => leftOut.has(name)));
  const env = left.length === lines.length ? original.raw.env : left.join("\n");
  const resolved = resolvedFor(original, rawText(env) ?? "");
  if ("unread" in resolved || !sameVariables(resolved.variables, wanted)) {
    throw new Error(
      "The environment of the copy cannot be written as the original's without the variables the restore leaves out.",
    );
  }
  return { command, args: [...startup.arguments], env };
}
