// The compose files the adapter deploys on Dokploy: jobs, the agent, and two helpers of a database's data volume
// (docs/adr/0014-dokploy-adapter.md). Scripts travel in the file itself (`configs` with `content`), so that nothing
// is written on the server; secret variables travel in the service's environment (Dokploy's `env`), never in the file.

import {
  type DatabaseRef,
  JOB_RESULT_MARKER,
  type JobDefinition,
  type JobTask,
  type ResourceName,
  Secret,
  type TaskVariable,
} from "@pitrus/core";

import { derivedName, PLATFORM_NETWORK } from "./names.js";

/** A variable of the service's environment, which the compose file reads as `${NAME}`. */
export interface EnvironmentEntry {
  readonly name: string;
  readonly value: string | Secret;
}

/** A compose file and the environment it reads. */
export interface RenderedService {
  readonly composeFile: string;
  readonly environment: readonly EnvironmentEntry[];
}

/** Where the control volume of a job is mounted: each task leaves its exit code there for those that come after. */
export const CONTROL_PATH = "/pitrus-control";

/** The user the agent's image runs as, to whom a task of root's gives the volumes a job shares (ADR 0019). */
export const AGENT_USER_ID = 10001;

/** How long a task not of root's waits, in seconds, until it can write in the volumes its job shares. */
export const SHARED_VOLUME_WAIT_SECONDS = 300;

/** The variable by which the wrapper knows where a task mounts its job's work volume. */
const WORK_PATH_VARIABLE = "PITRUS_JOB_WORK_PATH";

/** Where a task's wrapper and script are mounted. */
const SCRIPT_DIRECTORY = "/pitrus";

/** What the wrapper prints when it does not run a task, because one it comes after did not succeed. */
export const SKIPPED_MARKER = "pitrus-job-skipped";

/** What the wrapper leaves in the control volume for a task it skipped: not 0, so that those after it skip too. */
export const SKIPPED_CODE = "skipped";

/** What the wrapper prints, and leaves, for a task that started once and never left its code: it never reruns it. */
export const INTERRUPTED_MARKER = "pitrus-job-interrupted";
export const INTERRUPTED_CODE = "interrupted";

/**
 * The wrapper of every task, run by `sh` as the container's first process with the task's name and the names of the
 * tasks it comes after. It waits for each of them to leave its exit code in the control volume, runs the task's
 * script only if all exited with 0, and prints the result line last (`JOB_RESULT_MARKER`). A task it skips leaves
 * `skipped`, so that the tasks after it do not wait for it forever. Both lines start with a line break: the task's
 * last output may lack one, and the line would then not start with the marker. The order of the tasks is the
 * wrapper's, not compose's `depends_on`: compose stops starting a project's services at the first failed dependency,
 * which would leave a task that does not depend on it unstarted.
 *
 * A task runs once, whatever Dokploy does: the control volume outlives a second `docker compose up`, which starts the
 * ended containers again. A task that already left its code prints its line again and ends with it; one that started
 * and never left a code, its container killed, leaves `interrupted` and ends without running its script again.
 *
 * The tasks of a job run as their image's user: the database's image as root, the agent's as its own user, which
 * never runs as root. Docker gives a new volume the owner of the folder it is mounted on in the first container that
 * mounts it, root's where the image lacks it. So a task of root's first gives the control volume and the work volume
 * to the agent's user, and a task of another user waits, bounded, until it can write in them (ADR 0019).
 */
export const WRAPPER_SCRIPT = [
  "# The wrapper of a task of a Pitrus job: waits, runs the task's script once, reports its exit code.",
  'task="$1"',
  "shift",
  `work="\${${WORK_PATH_VARIABLE}:-}"`,
  'if [ "$(id -u)" = 0 ]; then',
  `  chown ${String(AGENT_USER_ID)}:${String(AGENT_USER_ID)} "${CONTROL_PATH}" \${work:+"$work"}`,
  "else",
  "  waited=0",
  `  until [ -w "${CONTROL_PATH}" ] && { [ -z "$work" ] || [ -w "$work" ]; }; do`,
  `    if [ "$waited" -ge ${String(SHARED_VOLUME_WAIT_SECONDS)} ]; then`,
  `      printf '%s\n' "The volumes of the job stay out of reach of this task's user." >&2`,
  "      exit 1",
  "    fi",
  "    sleep 1",
  "    waited=$((waited + 1))",
  "  done",
  "fi",
  "leave() {",
  `  printf '%s' "$1" > "${CONTROL_PATH}/$task.part" && mv "${CONTROL_PATH}/$task.part" "${CONTROL_PATH}/$task"`,
  "}",
  `if [ ! -f "${CONTROL_PATH}/$task" ] && [ -f "${CONTROL_PATH}/$task.started" ]; then leave ${INTERRUPTED_CODE}; fi`,
  `if [ -f "${CONTROL_PATH}/$task" ]; then`,
  `  code="$(cat "${CONTROL_PATH}/$task")"`,
  '  case "$code" in',
  `    ${SKIPPED_CODE}) printf '\n%s %s\n' "${SKIPPED_MARKER}" "$task"; exit 0 ;;`,
  `    ${INTERRUPTED_CODE}) printf '\n%s %s\n' "${INTERRUPTED_MARKER}" "$task"; exit 1 ;;`,
  "  esac",
  `  printf '\n%s %s %s\n' "${JOB_RESULT_MARKER}" "$task" "$code"`,
  '  exit "$code"',
  "fi",
  'for before in "$@"; do',
  `  while [ ! -f "${CONTROL_PATH}/$before" ]; do sleep 1; done`,
  `  if [ "$(cat "${CONTROL_PATH}/$before")" != "0" ]; then`,
  `    leave ${SKIPPED_CODE}`,
  `    printf '\n%s %s after %s\n' "${SKIPPED_MARKER}" "$task" "$before"`,
  "    exit 0",
  "  fi",
  "done",
  `: > "${CONTROL_PATH}/$task.started"`,
  `sh ${SCRIPT_DIRECTORY}/task.sh`,
  "code=$?",
  'leave "$code"',
  `printf '\n%s %s %s\n' "${JOB_RESULT_MARKER}" "$task" "$code"`,
  'exit "$code"',
  "",
].join("\n");

/** The first line of a job's compose file: the tasks and their order, which the adapter reads back. */
const JOB_HEADER = "# pitrus-job ";

/** A task of a job as the adapter reads it back from the job's compose file. */
export interface JobOutline {
  readonly tasks: readonly { readonly name: string; readonly after: readonly string[] }[];
}

/** Reads the tasks of a job from its compose file, or `undefined` if the file is not one of a job. */
export function readJobOutline(composeFile: string): JobOutline | undefined {
  const first = composeFile.split("\n", 1)[0] ?? "";
  if (!first.startsWith(JOB_HEADER)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(first.slice(JOB_HEADER.length));
    if (typeof parsed !== "object" || parsed === null || !("tasks" in parsed) || !Array.isArray(parsed.tasks)) {
      return undefined;
    }
    const tasks = parsed.tasks.flatMap((task: unknown) => {
      if (typeof task !== "object" || task === null || !("name" in task) || !("after" in task)) return [];
      const { name, after } = task;
      if (typeof name !== "string" || !Array.isArray(after)) return [];
      return [{ name, after: after.filter((item): item is string => typeof item === "string") }];
    });
    return { tasks };
  } catch {
    return undefined;
  }
}

/** A string in a compose file: a YAML double-quoted string, with `$` doubled since compose interpolates it. */
function quoted(value: string): string {
  return JSON.stringify(value).replaceAll("$", "$$$$");
}

/** The name of a task's secret variable in the service's environment. */
function environmentName(task: string, variable: string): string {
  return `PITRUS_${task.replaceAll("-", "_").toUpperCase()}__${variable}`;
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function checkVariable(variable: TaskVariable): void {
  if (!VARIABLE_NAME.test(variable.name)) {
    throw new Error("A variable name holds letters, digits and underscores only, and does not start with a digit.");
  }
}

/** The `environment:` lines of a container, and the secret entries it reads from the service's environment. */
function environmentOf(
  owner: string,
  variables: readonly TaskVariable[],
  indent: string,
): { lines: string[]; entries: EnvironmentEntry[] } {
  const lines: string[] = [];
  const entries: EnvironmentEntry[] = [];
  for (const variable of variables) {
    checkVariable(variable);
    if (variable.value instanceof Secret) {
      const name = environmentName(owner, variable.name);
      entries.push({ name, value: variable.value });
      lines.push(`${indent}${variable.name}: "\${${name}}"`);
    } else {
      lines.push(`${indent}${variable.name}: ${quoted(variable.value)}`);
    }
  }
  return { lines: lines.length > 0 ? [`${indent.slice(2)}environment:`, ...lines] : [], entries };
}

/** What a job's compose file needs to know of the job's database. */
export interface JobDatabase {
  /** The database's image, for the tasks on it. */
  readonly image: string;
  /** The name of its data volume, for the tasks that mount it. */
  readonly dataVolume: string;
  /**
   * Whether the job declares the data volume as its own rather than external. Only the wipe job does: compose then
   * creates the volume of a database that never started, and deleting the job with its volumes removes it; a volume
   * that exists stays, emptied.
   */
  readonly ownsDataVolume?: boolean;
}

/** The compose file of a job, and the secret variables it reads. */
export function renderJob(job: JobDefinition, database: JobDatabase): RenderedService {
  checkTasks(job.tasks);
  if (database.ownsDataVolume !== true && job.tasks.some((task) => task.dataVolumePath !== undefined)) {
    // Its volume helper is named after it.
    volumeHelperName(job.name);
  }
  const outline: JobOutline = { tasks: job.tasks.map((task) => ({ name: task.name, after: [...task.after] })) };
  const configs = [
    "configs:",
    "  pitrus-wrapper:",
    `    content: ${quoted(WRAPPER_SCRIPT)}`,
    ...job.tasks.flatMap((task) => [`  pitrus-task-${task.name}:`, `    content: ${quoted(task.script)}`]),
    // A task's files travel as the scripts do: in the compose file, as no variable of the system holds a long list.
    ...job.tasks.flatMap((task) =>
      (task.files ?? []).flatMap((file, index) => [
        `  pitrus-file-${task.name}-${String(index)}:`,
        `    content: ${quoted(file.content)}`,
      ]),
    ),
  ];
  const services: string[] = ["services:"];
  const environment: EnvironmentEntry[] = [];
  for (const task of job.tasks) {
    const image = task.image === "agent" ? job.agentImage : database.image;
    const variables = environmentOf(
      task.name,
      [...task.variables, ...(task.workPath === undefined ? [] : [{ name: WORK_PATH_VARIABLE, value: task.workPath }])],
      "      ",
    );
    environment.push(...variables.entries);
    const volumes = [
      `      - "control:${CONTROL_PATH}"`,
      ...(task.workPath === undefined ? [] : [`      - ${quoted(`work:${task.workPath}`)}`]),
      ...(task.dataVolumePath === undefined ? [] : [`      - ${quoted(`data:${task.dataVolumePath}`)}`]),
    ];
    services.push(
      `  ${task.name}:`,
      `    image: ${quoted(image)}`,
      '    restart: "no"',
      `    entrypoint: [${["sh", `${SCRIPT_DIRECTORY}/wrapper.sh`, task.name, ...task.after].map(quoted).join(", ")}]`,
      "    configs:",
      "      - source: pitrus-wrapper",
      `        target: ${SCRIPT_DIRECTORY}/wrapper.sh`,
      `      - source: pitrus-task-${task.name}`,
      `        target: ${SCRIPT_DIRECTORY}/task.sh`,
      ...(task.files ?? []).flatMap((file, index) => [
        `      - source: pitrus-file-${task.name}-${String(index)}`,
        `        target: ${quoted(file.path)}`,
      ]),
      ...variables.lines,
      "    volumes:",
      ...volumes,
      ...(task.network ? [`    networks: [${PLATFORM_NETWORK}]`] : []),
    );
  }
  const volumes = ["volumes:", "  control: {}"];
  if (job.tasks.some((task) => task.workPath !== undefined)) {
    volumes.push("  work: {}");
  }
  if (job.tasks.some((task) => task.dataVolumePath !== undefined)) {
    // External: created before the job by the volume helper, and never deleted with the job; the wipe job's own.
    volumes.push("  data:", ...(database.ownsDataVolume === true ? [] : ["    external: true"]));
    volumes.push(`    name: ${quoted(database.dataVolume)}`);
  }
  const networks = job.tasks.some((task) => task.network)
    ? ["networks:", `  ${PLATFORM_NETWORK}:`, "    external: true"]
    : [];
  const composeFile = [`${JOB_HEADER}${JSON.stringify(outline)}`, ...configs, ...services, ...volumes, ...networks];
  return { composeFile: `${composeFile.join("\n")}\n`, environment };
}

const TASK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Checks the names of a job's tasks and that the tasks they come after are in the job, without a cycle. */
/** A path a task reads a file at: absolute, plain, outside the folders of the job and of the task's volumes. */
const FILE_PATH = /^\/[A-Za-z0-9._/-]+$/u;

function checkFiles(task: JobTask): void {
  const paths = (task.files ?? []).map((file) => file.path);
  const taken = [SCRIPT_DIRECTORY, CONTROL_PATH, task.workPath, task.dataVolumePath].filter(
    (path) => path !== undefined,
  );
  for (const path of paths) {
    if (!FILE_PATH.test(path) || path.split("/").some((part) => part === "." || part === "..")) {
      throw new Error("A task reads a file at a path that is not plain and absolute.");
    }
    if (taken.some((folder) => path === folder || path.startsWith(`${folder}/`))) {
      throw new Error("A task reads a file inside a folder of its job or of its volumes.");
    }
  }
  if (new Set(paths).size !== paths.length) throw new Error("A task reads two files at one path.");
}

function checkTasks(tasks: readonly JobTask[]): void {
  const names = new Set<string>();
  for (const task of tasks) {
    if (!TASK_NAME.test(task.name)) {
      throw new Error("A task's name holds lower-case letters, digits and single hyphens only.");
    }
    if (names.has(task.name)) {
      throw new Error("Two tasks of a job have the same name.");
    }
    names.add(task.name);
    checkFiles(task);
  }
  const after = new Map(tasks.map((task) => [task.name, task.after]));
  for (const task of tasks) {
    if (task.after.some((name) => !names.has(name))) {
      throw new Error("A task comes after a task that is not in its job.");
    }
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (name: string): void => {
    if (done.has(name)) return;
    if (visiting.has(name)) throw new Error("The tasks of a job wait for each other in a cycle.");
    visiting.add(name);
    for (const before of after.get(name) ?? []) visit(before);
    visiting.delete(name);
    done.add(name);
  };
  for (const task of tasks) visit(task.name);
}

/**
 * The compose file that creates a database's data volume before a job mounts it: the volume then belongs to this
 * helper's compose project, which is deleted without its volumes right after, so that deleting the job with its
 * volumes never reaches the data volume (docs/adr/0014-dokploy-adapter.md).
 */
export function renderVolumeHelper(image: string, dataVolume: string): RenderedService {
  const composeFile = [
    "services:",
    "  volume:",
    `    image: ${quoted(image)}`,
    '    restart: "no"',
    '    entrypoint: ["sh", "-c", "true"]',
    '    volumes: ["data:/pitrus-data"]',
    "volumes:",
    "  data:",
    `    name: ${quoted(dataVolume)}`,
  ];
  return { composeFile: `${composeFile.join("\n")}\n`, environment: [] };
}

/** Where the wipe job mounts the data volume of a database it empties. */
export const WIPE_PATH = "/pitrus-data";

/** The name of the task that empties a data volume. */
export const WIPE_TASK = "wipe";

/** The task that empties a data volume, before its database is deleted. */
export function wipeTask(): JobTask {
  return {
    name: WIPE_TASK,
    image: "database",
    script: `find ${WIPE_PATH} -mindepth 1 -delete\ntest -z "$(ls -A ${WIPE_PATH})"\n`,
    variables: [],
    dataVolumePath: WIPE_PATH,
    network: false,
    after: [],
  };
}

/**
 * Where the agent's service mounts its volume, which keeps the log and the backups until they are listed: the agent's
 * own default data path (`PITRUS_DATA_PATH`), a folder its image creates for its user, so that Docker gives a new
 * volume the folder's owner.
 */
export const AGENT_SPOOL_PATH = "/var/lib/pitrus-agent";

/**
 * How long the agent has to stop before it is killed: at SIGTERM, it writes its last index parts and its state, which
 * Docker's ten seconds by default may cut short.
 */
export const AGENT_STOP_GRACE_PERIOD = "60s";

/** The compose file of the agent's service, and the secret settings it reads. */
export function renderAgent(image: string, settings: readonly TaskVariable[]): RenderedService {
  const variables = environmentOf("agent", settings, "      ");
  const composeFile = [
    "services:",
    "  agent:",
    `    image: ${quoted(image)}`,
    "    restart: unless-stopped",
    `    stop_grace_period: ${AGENT_STOP_GRACE_PERIOD}`,
    ...variables.lines,
    `    volumes: [${quoted(`spool:${AGENT_SPOOL_PATH}`)}]`,
    `    networks: [${PLATFORM_NETWORK}]`,
    "volumes:",
    "  spool: {}",
    "networks:",
    `  ${PLATFORM_NETWORK}:`,
    "    external: true",
  ];
  return { composeFile: `${composeFile.join("\n")}\n`, environment: variables.entries };
}

/** A reference compose interpolates, which Dokploy leaves unescaped when it writes the environment for compose. */
const INTERPOLATED = /\$\{[A-Za-z_][A-Za-z0-9_]*(?::?[-+?][^{}]*)?\}/u;

/** A reference Dokploy resolves itself: `${{project.NAME}}`, `${{environment.NAME}}`, `${{NAME}}`. */
const RESOLVED = /\$\{\{.*?\}\}/u;

/**
 * Whether Dokploy would change a value of a service's environment written as `NAME='value'`, as the live tests check
 * for each supported release (docs/adr/0014-dokploy-adapter.md). Dokploy parses the environment with dotenv, resolves
 * its own references, then writes it again for compose, escaping `\\`, `"` and every `$` but compose's references
 * (`prepareEnvironmentVariablesForFile`). A value changes if it holds a reference either resolves, or a carriage
 * return, which dotenv turns into a line break; or a single quote with `#` or a line break: dotenv then reads it
 * unquoted, up to that character.
 */
export function changedByDokploy(value: string): boolean {
  return (
    INTERPOLATED.test(value) ||
    RESOLVED.test(value) ||
    value.includes("\r") ||
    (value.includes("'") && /[#\n]/u.test(value))
  );
}

/**
 * Whether Dokploy fails a deployment on a value of its environment (`prepareEnvironmentVariables`): one that refers
 * to its vault, `${{vault.`, closed or not, or one with a line after the first that starts, once trimmed, with
 * `enc:v1:`, which it takes for an encrypted value.
 */
export function failsInDokploy(value: string): boolean {
  return (
    value.includes("${{vault.") ||
    value
      .split("\n")
      .slice(1)
      .some((line) => line.trim().startsWith("enc:v1:"))
  );
}

/**
 * The most a compose service's file and environment weigh together, in bytes of UTF-8, for Dokploy to deploy it.
 * Dokploy writes both into the deployment's folder by commands that carry them in base64 (`echo "<base64>" | base64
 * -d`), each run as one argument of a shell, which Linux bounds at 131,072 bytes (`MAX_ARG_STRLEN`). Past it, the
 * deployment fails before a line of its log is written. The command of the build carries the file again, rewritten
 * with the domains, and the environment with the project's: base64 makes 80,000 bytes about 106,700, which leaves
 * room for the rest of the command, the file's rewriting and the project's variables (docs/adr/0040).
 */
export const MAX_COMPOSE_BYTES = 80_000;

/**
 * Refuses a compose service Dokploy could not deploy, before anything is created or changed.
 *
 * @throws If its file and environment weigh more than {@link MAX_COMPOSE_BYTES}: the message gives the size and the
 *   limit, never their content.
 */
export function checkComposeSize(composeFile: string, env: string): void {
  const encoder = new TextEncoder();
  const size = encoder.encode(composeFile).length + encoder.encode(env).length;
  if (size > MAX_COMPOSE_BYTES) {
    throw new Error(
      `The compose service's file and environment weigh ${String(size)} bytes, more than the ` +
        `${String(MAX_COMPOSE_BYTES)} Dokploy deploys.`,
    );
  }
}

/**
 * The service's environment as Dokploy stores it, one `NAME='value'` line per entry. A value Dokploy would change on
 * its way to the container (`changedByDokploy`), or fail the deployment on (`failsInDokploy`), is refused without
 * being shown.
 */
export function environmentText(entries: readonly EnvironmentEntry[]): string {
  return entries
    .map((entry) => {
      const value = entry.value instanceof Secret ? entry.value.reveal() : entry.value;
      if (changedByDokploy(value) || failsInDokploy(value)) {
        throw new Error(
          `The value of ${entry.name} holds what Dokploy would change or refuse: a reference, a carriage return, ` +
            `a quote with "#" or a line break, or a line that starts with "enc:v1:".`,
        );
      }
      return `${entry.name}='${value}'`;
    })
    .join("\n");
}

/** The name of the job that empties the data volume of a database before it is deleted. */
export function wipeJobName(databaseName: string): ResourceName {
  return derivedName(databaseName, "wipe");
}

/** The job that empties the data volume of a database before it is deleted. */
export function wipeJob(databaseName: string, database: DatabaseRef, image: string): JobDefinition {
  return { name: wipeJobName(databaseName), database: { ref: database }, agentImage: image, tasks: [wipeTask()] };
}

/** What the wipe job knows of its database: it declares the data volume as its own. */
export function wipeDatabase(image: string, dataVolume: string): JobDatabase {
  return { image, dataVolume, ownsDataVolume: true };
}

/** The name of the helper that creates the data volume of a job's database. */
export function volumeHelperName(jobName: string): ResourceName {
  return derivedName(jobName, "volume");
}
