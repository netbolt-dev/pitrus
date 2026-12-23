// The start-up of a restored copy (docs/adr/0021-start-a-restored-copy-from-the-original-s-start-up.md): the
// original's command and arguments, as the platform reports them, read as the official image and `postgres` read them,
// without the settings that run a command or load code, and without those the restore keeps off for good, which its
// own files then set. A setting passed at start-up beats every configuration file, so these never reach the copy's
// start-up. What cannot be read, or cannot be neutralized, is refused, never copied as it is.

import {
  type CopyContext,
  type RenderedSettings,
  type StartupVariable,
  UnreadableImageError,
  UnreadableStartupError,
} from "@pitrus/core";

/**
 * Settings that run a command, load code from elsewhere, or steer a recovery: the copy starts without them, and the
 * restore's own files decide. The same as the filter of the configuration files (SANITIZE_AWK), but for the files the
 * server is pointed at, which the platform mounts unchanged into the copy. `ssl_passphrase_command` and
 * `pgsodium.getkey_script` stay (ADR 0021): they only give the copy a secret it needs to start or to read its data,
 * and the start-up comes from the platform, which only the person sets and the agent cannot touch. The filter of the
 * files, which come from a backup, disables them.
 */
const DROPPED: ReadonlySet<string> = new Set([
  "archive_command",
  "archive_cleanup_command",
  "archive_library",
  "archive_mode",
  "recovery_end_command",
  "restore_command",
  "dynamic_library_path",
  "jit_provider",
  "extension_destdir",
  "extension_control_path",
  "primary_conninfo",
  "primary_slot_name",
  "promote_trigger_file",
  "standby_mode",
  "recovery_min_apply_delay",
  "plperl.on_init",
  "plperl.on_plperl_init",
  "plperl.on_plperlu_init",
  "pltcl.start_proc",
  "pltclu.start_proc",
  "plv8.start_proc",
]);

/**
 * Settings the restore keeps off for good in the copy's `postgresql.auto.conf` (NEUTRALIZE_FUNCTION): passed at
 * start-up, they would beat it, and the copy would run the original's subscriptions, wait for its standbys, run its
 * scheduled jobs or read the SNI file whose lines run a command.
 */
const KEPT_OFF: ReadonlySet<string> = new Set([
  "max_logical_replication_workers",
  "synchronous_standby_names",
  "cron.launch_active_jobs",
  "timescaledb.max_background_workers",
  "ssl_sni",
]);

/**
 * Settings that point the server at files the restore cannot neutralize: a configuration file other than the data
 * directory's, which the platform mounts into the copy as it is, a directive that reads one, or another data directory,
 * whose `postgresql.conf` and `postgresql.auto.conf` the restore never wrote. The option `-D` is refused alike.
 */
const REFUSED: ReadonlySet<string> = new Set([
  "config_file",
  "data_directory",
  "include",
  "include_dir",
  "include_if_exists",
]);

/** Settings that list libraries: kept only when they name installed libraries alone. */
const LIBRARIES: ReadonlySet<string> = new Set([
  "shared_preload_libraries",
  "session_preload_libraries",
  "local_preload_libraries",
  "oauth_validator_libraries",
  "output_plugin_libraries",
]);

/**
 * Libraries whose background workers act outside the database, with no setting that stops them (NEUTRALIZE_FUNCTION),
 * such as pg_auto_failover's monitor, which probes the other nodes, and pg_cron: the restore keeps it loaded only where
 * its library knows `cron.launch_active_jobs`, which only the database's image tells, after this start-up is decided.
 */
const OUTBOUND: ReadonlySet<string> = new Set([
  "pg_net",
  "pglogical",
  "citus",
  "spock",
  "pgactive",
  "bdr",
  "pgautofailover",
  "pg_cron",
]);

const NAME = /^[a-z_][a-z0-9_$]*(?:\.[a-z_][a-z0-9_$]*)?$/u;
const BARE_LIBRARIES = /^[A-Za-z0-9_., -]*$/u;

/** Whether a text holds a control character: a line break, a NUL, an escape. */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Options of `postgres` that take a value and set a harmless setting: buffers, debug level, port... Not `-D`, which
 * points the server at another data directory (REFUSED).
 */
const VALUED_OPTIONS: ReadonlySet<string> = new Set(["B", "d", "f", "h", "k", "N", "p", "S", "W"]);
/** Options of `postgres` without a value that set a harmless setting: fsync off, TCP, TLS... */
const FLAG_OPTIONS: ReadonlySet<string> = new Set(["e", "F", "i", "l", "O", "P", "s"]);

const UNREADABLE_COMMAND =
  "The original database starts with a command Pitrus does not read: only the entry point of PostgreSQL's image, or " +
  "the server itself, is copied into a restored copy.";
const UNREADABLE_OPTION =
  "The original database starts with an option of the server Pitrus does not read, so it cannot start a copy of it.";
const UNREADABLE_SETTING =
  "The original database starts with a setting Pitrus does not read, so it cannot start a copy of it.";
const UNREADABLE_LINE =
  "The original database's configuration holds a line Pitrus does not read, so it cannot start a copy of it.";
const UNREADABLE_IMAGE =
  "The original database runs an image whose entry point Pitrus does not read: only PostgreSQL's official image, " +
  "and the images built on it that keep its entry point (postgis, pgvector, timescaledb), are restored.";
const UNREADABLE_VARIABLE =
  "The original database's environment holds a variable whose name Pitrus does not read, so it cannot start a copy " +
  "of it.";
const REFUSED_DATA_DIRECTORY =
  "The original database keeps its data directory (PGDATA) outside the volume a restore fills, or writes it with " +
  "other characters than letters, digits, '.', '_', '/' and '-': the copy would start on an empty folder. Move it " +
  "into the data volume first, under a plain name.";
const REFUSED_FILE =
  "The original database starts with another data directory or a configuration file of its own (-D, " +
  "data_directory, config_file or include), which a restore cannot neutralize: the copy would run the commands it " +
  "sets. Move those settings into the start-up arguments first.";

/** What becomes of an item of the start-up: kept, dropped, or written again. */
type Fate = { readonly kind: "keep" } | { readonly kind: "drop" } | { readonly kind: "write"; readonly item: string };

const KEEP: Fate = { kind: "keep" };
const DROP: Fate = { kind: "drop" };

/** What becomes of a setting, by its name as PostgreSQL reads it: kept, dropped, or its list of libraries written again. */
function settingFate(
  name: string,
  value: string,
): { kind: "keep" } | { kind: "drop" } | { kind: "value"; value: string } {
  if (!NAME.test(name) || hasControl(value)) {
    throw new UnreadableStartupError(UNREADABLE_SETTING);
  }
  if (REFUSED.has(name)) {
    throw new UnreadableStartupError(REFUSED_FILE);
  }
  if (DROPPED.has(name) || KEPT_OFF.has(name) || name.startsWith("recovery_target")) {
    return { kind: "drop" };
  }
  if (LIBRARIES.has(name)) {
    if (!BARE_LIBRARIES.test(value)) {
      return { kind: "drop" };
    }
    if (name === "shared_preload_libraries") {
      const items = value.split(",").map((item) => item.trim());
      const kept = items.filter((item) => item !== "" && !OUTBOUND.has(item.toLowerCase().replace(/\.so$/u, "")));
      if (kept.length !== items.filter((item) => item !== "").length) {
        return { kind: "value", value: kept.join(",") };
      }
    }
  }
  return { kind: "keep" };
}

/** A setting's name as `postgres` reads it from its arguments: case aside, `-` read as `_`. */
function argumentName(name: string): string {
  return name.toLowerCase().replaceAll("-", "_");
}

/** The fate of a `name=value` item of the arguments, `prefix` being what precedes it in the item (`-c`, `--`, or none). */
function assignmentFate(prefix: string, assignment: string): Fate {
  const equals = assignment.indexOf("=");
  if (equals <= 0) {
    throw new UnreadableStartupError(UNREADABLE_SETTING);
  }
  const name = assignment.slice(0, equals);
  const fate = settingFate(argumentName(name), assignment.slice(equals + 1));
  if (fate.kind === "value") {
    return { kind: "write", item: `${prefix}${name}=${fate.value}` };
  }
  return fate.kind === "drop" ? DROP : KEEP;
}

/**
 * The fate of each item of the options of `postgres`, as its `getopt` reads them: `-c name=value` in one item or two,
 * `--name=value`, and the options that set a harmless setting. Anything else, an argument that is not an option
 * included, is refused.
 */
function optionFates(options: readonly string[]): Fate[] {
  const fates: Fate[] = [];
  for (let i = 0; i < options.length; i++) {
    const item = options[i] ?? "";
    if (item.startsWith("--")) {
      fates.push(assignmentFate("--", item.slice(2)));
      continue;
    }
    if (!item.startsWith("-") || item.length < 2) {
      throw new UnreadableStartupError(UNREADABLE_OPTION);
    }
    const letter = item[1] ?? "";
    const attached = item.slice(2);
    if (letter === "D") {
      throw new UnreadableStartupError(REFUSED_FILE);
    }
    if (letter === "c") {
      if (attached !== "") {
        fates.push(assignmentFate("-c", attached));
        continue;
      }
      const next = options[i + 1];
      if (next === undefined) {
        throw new UnreadableStartupError(UNREADABLE_SETTING);
      }
      const fate = assignmentFate("", next);
      fates.push(fate.kind === "drop" ? DROP : KEEP, fate);
      i++;
      continue;
    }
    if (VALUED_OPTIONS.has(letter)) {
      if (hasControl(item)) {
        throw new UnreadableStartupError(UNREADABLE_OPTION);
      }
      fates.push(KEEP);
      if (attached === "") {
        if (options[i + 1] === undefined || hasControl(options[i + 1] ?? "")) {
          throw new UnreadableStartupError(UNREADABLE_OPTION);
        }
        fates.push(KEEP);
        i++;
      }
      continue;
    }
    if (FLAG_OPTIONS.has(letter) && attached === "") {
      fates.push(KEEP);
      continue;
    }
    throw new UnreadableStartupError(UNREADABLE_OPTION);
  }
  return fates;
}

function basename(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/**
 * The fate of every word the container runs with: the command's, then the arguments'. Without a command of its own,
 * the official image runs its entry point with the arguments, or with `postgres` when there are none, and puts
 * `postgres` before arguments that start with an option. With one, the command is that entry point or the server.
 */
function argumentFates(command: readonly string[] | undefined, args: readonly string[]): Fate[] {
  const words = [...(command ?? []), ...args];
  const skipped = serverWords(command, args);
  return [...Array.from({ length: skipped }, () => KEEP), ...optionFates(words.slice(skipped))];
}

/**
 * How many of the words the container runs with come before the server's options: the entry point and `postgres`.
 *
 * @throws {@link UnreadableStartupError} If the command is neither the image's entry point nor the server.
 */
function serverWords(command: readonly string[] | undefined, args: readonly string[]): number {
  const words = [...(command ?? []), ...args];
  if (words.some((word) => word === "")) {
    throw new UnreadableStartupError(UNREADABLE_COMMAND);
  }
  let skipped: number;
  if (command === undefined || command.length === 0) {
    skipped = args[0] === "postgres" ? 1 : 0;
    if (skipped === 0 && args.length > 0 && !(args[0] ?? "").startsWith("-")) {
      throw new UnreadableStartupError(UNREADABLE_COMMAND);
    }
  } else {
    const program = basename(command[0] ?? "");
    if (program === "postgres") {
      skipped = 1;
    } else if (program === "docker-entrypoint.sh") {
      const next = words[1];
      if (next === undefined || (next !== "postgres" && !next.startsWith("-"))) {
        throw new UnreadableStartupError(UNREADABLE_COMMAND);
      }
      skipped = next === "postgres" ? 2 : 1;
    } else {
      throw new UnreadableStartupError(UNREADABLE_COMMAND);
    }
  }
  return skipped;
}

function applyFates(items: readonly string[], fates: readonly Fate[]): string[] {
  return items.flatMap((item, index) => {
    const fate = fates[index] ?? KEEP;
    if (fate.kind === "drop") return [];
    return [fate.kind === "write" ? fate.item : item];
  });
}

// A line of a configuration file: a name, an optional `=`, a quoted value without escapes or a plain one, an optional
// comment. What PostgreSQL would read otherwise (escapes, a name after a carriage return) is refused.
const LINE =
  /^[ \t]*([A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)?)[ \t]*=?[ \t]*(?:'((?:[^'\\]|'')*)'|([A-Za-z0-9_.:+-]+))[ \t]*(?:#.*)?$/u;

/**
 * The setting a line of a configuration file sets, its name as written, or undefined for an empty line or a comment.
 *
 * @throws {@link UnreadableStartupError} If the line is not one it reads.
 */
function lineSetting(line: string): { readonly name: string; readonly value: string } | undefined {
  if (hasControl(line.replaceAll("\t", " "))) {
    throw new UnreadableStartupError(UNREADABLE_LINE);
  }
  const rest = line.trimStart();
  if (rest === "" || rest.startsWith("#")) {
    return undefined;
  }
  const match = LINE.exec(line);
  const name = match?.[1];
  if (match === null || name === undefined) {
    throw new UnreadableStartupError(UNREADABLE_LINE);
  }
  return { name, value: match[2]?.replaceAll("''", "'") ?? match[3] ?? "" };
}

function lineFates(lines: readonly string[]): Fate[] {
  return lines.map((line) => {
    const setting = lineSetting(line);
    if (setting === undefined) {
      return KEEP;
    }
    const fate = settingFate(setting.name.toLowerCase(), setting.value);
    if (fate.kind === "value") {
      return { kind: "write", item: `${setting.name} = '${fate.value}'` };
    }
    return fate.kind === "drop" ? DROP : KEEP;
  });
}

/**
 * The images whose entry point is the official image's (`docker-entrypoint.sh`, then `postgres`), by their name on
 * Docker Hub: the official image and those built on it. Another image may start the server its own way (Bitnami's,
 * Patroni's), with settings and files this reading does not see.
 */
const READ_IMAGES: ReadonlySet<string> = new Set([
  "postgres",
  "postgis/postgis",
  "pgvector/pgvector",
  "timescale/timescaledb",
]);

/** The name of an image on Docker Hub, without its registry, tag or digest, or undefined for another registry. */
function hubName(image: string): string | undefined {
  let name = image.split("@", 1)[0] ?? "";
  const lastSlash = name.lastIndexOf("/");
  const colon = name.indexOf(":", lastSlash + 1);
  if (colon >= 0) name = name.slice(0, colon);
  for (const registry of ["docker.io/", "index.docker.io/", "registry-1.docker.io/"]) {
    if (name.startsWith(registry)) name = name.slice(registry.length);
  }
  if (name.startsWith("library/")) name = name.slice("library/".length);
  // A first part with a dot, a colon or "localhost" names another registry.
  const first = name.split("/", 1)[0] ?? "";
  if (name.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost")) return undefined;
  return name.toLowerCase();
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** A folder written as an absolute path, without `.` or `..` parts, and without its trailing slashes. */
function plainFolder(path: string): string | undefined {
  const trimmed = path.replace(/\/+$/u, "");
  if (!trimmed.startsWith("/") || hasControl(trimmed)) return undefined;
  const parts = trimmed.split("/").slice(1);
  if (parts.some((part) => part === "" || part === "." || part === "..")) return undefined;
  return trimmed;
}

/**
 * Variables, other than the dynamic loader's, that make a process load or run code: glibc's iconv, the shells, and
 * the interpreters the procedural languages embed.
 */
const LOADS_CODE: ReadonlySet<string> = new Set([
  "GCONV_PATH",
  "BASH_ENV",
  "ENV",
  "SHELLOPTS",
  "BASHOPTS",
  "PS4",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "PERL5LIB",
  "PERLLIB",
  "PERL5OPT",
]);

/**
 * Variables that make every process, or the shell of the image's entry point (bash), load or run code before its
 * own: those of the dynamic loader (`LD_PRELOAD`, `LD_AUDIT`, `LD_LIBRARY_PATH` and every other `LD_`);
 * `GCONV_PATH`, where glibc's iconv loads the shared modules a `gconv-modules` file names, which the server reaches
 * through gettext when it translates its messages, and which may point into the restored folder; `BASH_ENV` and
 * `ENV`, a file bash and sh read first, which may be one the restore brings back from the backup; `SHELLOPTS`,
 * `BASHOPTS` and `PS4`, since `xtrace` from the environment makes bash expand `PS4`, and run what it substitutes,
 * before every command; and those of the interpreters that plpython and plperl embed in the server, which load
 * modules from a folder (`PYTHONPATH`, `PYTHONHOME`, `PERL5LIB`, `PERLLIB`), run a file (`PYTHONSTARTUP`), or take
 * options that load one (`PERL5OPT`, `-M`).
 */
export function loadsCode(name: string): boolean {
  return name.startsWith("LD_") || LOADS_CODE.has(name);
}

/** A data directory written with letters, digits, `.`, `_`, `/` and `-` only: no `#`, `$`, `{`, space or quote. */
const PLAIN_PATH = /^[A-Za-z0-9._/-]+$/u;

/**
 * The environment of a copy: the original's, without the variables that load code ({@link loadsCode}), and with
 * `PGDATA` only where it lies in the data volume the restore fills, which the restore then fills (RECONSTRUCT). Where
 * a name comes twice, the last one is the one the container gets, as with `PGDATA`, and each is checked.
 */
function restoredEnvironment(environment: readonly StartupVariable[], dataPath: string): readonly StartupVariable[] {
  const volume = plainFolder(dataPath);
  return environment.filter((variable) => {
    if (variable.unread !== undefined) throw new UnreadableStartupError(variable.unread);
    if (!VARIABLE_NAME.test(variable.name)) throw new UnreadableStartupError(UNREADABLE_VARIABLE);
    if (loadsCode(variable.name)) return false;
    if (variable.name === "PGDATA") {
      const value = variable.value.reveal();
      const folder = PLAIN_PATH.test(value) ? plainFolder(value) : undefined;
      if (volume === undefined || folder === undefined || (folder !== volume && !folder.startsWith(`${volume}/`))) {
        throw new UnreadableStartupError(REFUSED_DATA_DIRECTORY);
      }
    }
    return true;
  });
}

/**
 * The start-up of a restored copy, from the original's as the platform reports it, in the same channel: its command
 * kept, its settings that run a command, load code or steer a recovery left out, and those the restore keeps off for
 * good left to the restore's files; pg_cron and the libraries that act outside taken out of
 * `shared_preload_libraries`, and a list of libraries that names more than installed libraries left out. Its
 * environment loses the variables that load code.
 *
 * @throws {@link UnreadableImageError} If the image is not one whose entry point it reads, whatever the start-up.
 * @throws {@link UnreadableStartupError} If the start-up holds a command other than the image's entry point or the
 *   server, an option, a line or a variable it does not read, a configuration file of its own, which a restore cannot
 *   neutralize, or a data directory outside the data volume. The message quotes nothing of the start-up.
 */
export function restoredStartup(original: RenderedSettings, copy: CopyContext): RenderedSettings {
  const image = hubName(copy.image);
  if (image === undefined || !READ_IMAGES.has(image)) {
    throw new UnreadableImageError(UNREADABLE_IMAGE);
  }
  const environment =
    original.environment === undefined ? {} : { environment: restoredEnvironment(original.environment, copy.dataPath) };
  if (original.channel === "configuration-file") {
    return { channel: original.channel, lines: applyFates(original.lines, lineFates(original.lines)), ...environment };
  }
  const command = original.command;
  const fates = argumentFates(command, original.arguments);
  const length = command?.length ?? 0;
  const arguments_ = applyFates(original.arguments, fates.slice(length));
  if (command === undefined) {
    return { channel: original.channel, arguments: arguments_, ...environment };
  }
  return {
    channel: original.channel,
    command: applyFates(command, fates.slice(0, length)),
    arguments: arguments_,
    ...environment,
  };
}

/**
 * Settings a restored copy starts without, or with the restore's value, which a repoint gives back once the copy
 * becomes the working database (docs/adr/0036): archiving, logical replication, the scheduled jobs of pg_cron and
 * TimescaleDB, and the libraries the copy did not load. Never the standbys a copy would wait for, the SNI file it would
 * read, the settings that steer a recovery, nor those that load code from elsewhere.
 */
export const GIVEN_BACK: readonly string[] = Object.freeze([
  "archive_mode",
  "archive_command",
  "archive_library",
  "max_logical_replication_workers",
  "cron.launch_active_jobs",
  "timescaledb.max_background_workers",
  "shared_preload_libraries",
]);

const GIVEN_BACK_NAMES: ReadonlySet<string> = new Set(GIVEN_BACK);

/**
 * The settings `postgres` reads from its options, the last of each name, by its name as `postgres` reads it. The
 * options are those {@link optionFates} accepted.
 */
function optionSettings(options: readonly string[]): Map<string, string> {
  const settings = new Map<string, string>();
  const assign = (assignment: string): void => {
    const equals = assignment.indexOf("=");
    settings.set(argumentName(assignment.slice(0, equals)), assignment.slice(equals + 1));
  };
  for (let i = 0; i < options.length; i++) {
    const item = options[i] ?? "";
    if (item.startsWith("--")) {
      assign(item.slice(2));
    } else if (item[1] === "c") {
      if (item.length > 2) {
        assign(item.slice(2));
      } else {
        assign(options[i + 1] ?? "");
        i++;
      }
    } else if (VALUED_OPTIONS.has(item[1] ?? "") && item.length === 2) {
      i++;
    }
  }
  return settings;
}

/**
 * The start-up settings a repointed copy takes back from the original (docs/adr/0036), to add after its own in the
 * same channel: the original's settings of {@link GIVEN_BACK}, the last of each, which `postgres` then reads after
 * the copy's own. `shared_preload_libraries` comes back only where it names installed libraries alone, as the restore
 * reads it. Nothing when the original sets none of them.
 *
 * @throws {@link UnreadableStartupError} As {@link restoredStartup} does, for the same start-up, but the image.
 */
export function workingStartup(original: RenderedSettings): RenderedSettings {
  const settings = new Map<string, string>();
  if (original.channel === "configuration-file") {
    lineFates(original.lines);
    for (const line of original.lines) {
      const setting = lineSetting(line);
      if (setting !== undefined) settings.set(setting.name.toLowerCase(), setting.value);
    }
  } else {
    const words = [...(original.command ?? []), ...original.arguments];
    argumentFates(original.command, original.arguments);
    const options = words.slice(serverWords(original.command, original.arguments));
    for (const [name, value] of optionSettings(options)) settings.set(name, value);
  }
  const given = [...settings].filter(
    ([name, value]) =>
      GIVEN_BACK_NAMES.has(name) && (name !== "shared_preload_libraries" || BARE_LIBRARIES.test(value)),
  );
  if (original.channel === "configuration-file") {
    return {
      channel: original.channel,
      lines: given.map(([name, value]) => `${name} = '${value.replaceAll("'", "''")}'`),
    };
  }
  return { channel: original.channel, arguments: given.flatMap(([name, value]) => ["-c", `${name}=${value}`]) };
}
