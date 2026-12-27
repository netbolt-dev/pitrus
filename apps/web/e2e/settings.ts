// Shared by the configuration and the tests: each language runs against its own server.
import { fileURLToPath } from "node:url";

export const SETUP_TOKEN = "e2e-setup-token-0123456789abcdefghijklmnopqrstuvwxyz";

/** The languages of the whole suite. */
export const LANGUAGES = [
  { name: "en", locale: "en-US", port: 4301 },
  { name: "fr", locale: "fr-FR", port: 4302 },
] as const;

/** Every language of the interface: the suites that open each screen run in all of them (docs/adr/0043). */
export const EVERY_LANGUAGE = [...LANGUAGES, { name: "es", locale: "es-ES", port: 4303 }] as const;

/**
 * The suites, each against servers of its own, one per language, on an empty tool data: the journeys of one suite
 * do not see the accounts of the other. A project is named after its language, and its suite after the first. A
 * suite runs in the languages of the whole suite, or in every language.
 */
export const SUITES = [
  // The adapters of a deployed server, whose addresses do not exist here, but for the trials of the first visit
  // (docs/adr/0057), which the development entry answers.
  {
    prefix: "",
    file: "interface.spec.ts",
    portOffset: 0,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    env: { PITRUS_E2E_SCENE: "trials-only" },
  },
  {
    prefix: "keys-",
    file: "keys.spec.ts",
    portOffset: 10,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    env: { PITRUS_E2E_SCENE: "trials-only" },
  },
  {
    prefix: "tool-backup-",
    file: "tool-backup.spec.ts",
    portOffset: 50,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    env: { PITRUS_E2E_SCENE: "trials-only" },
  },
  // The first visit (docs/adr/0057), played with each way to sign in, on a desktop and on a phone: each test starts a
  // server of its own, on an empty tool data.
  {
    prefix: "visit-",
    file: "visit.spec.ts",
    portOffset: 25,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    every: true,
    startedByTests: true,
  },
  // Coming back with the rescue file, then the ways to sign in of one account (docs/adr/0057).
  {
    prefix: "recover-",
    file: "recover.spec.ts",
    portOffset: 35,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    every: true,
  },
  {
    prefix: "security-",
    file: "security.spec.ts",
    portOffset: 45,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    every: true,
  },
  // The kit, on its gallery: the build of the interface made with it (build:gallery), served by the same server.
  { prefix: "kit-", file: "kit.spec.ts", portOffset: 20, webRoot: "dist-gallery", entry: "dist/main.js" },
  // The procedures, against the development entry of the server: a fake platform, a bucket in memory, a fake agent.
  { prefix: "procedures-", file: "procedures.spec.ts", portOffset: 30, webRoot: "dist", entry: "dist-e2e/e2e.js" },
  // The simple level (docs/adr/0054): the same journeys, with the number of passkeys each asks for.
  { prefix: "simple-", file: "simple.spec.ts", portOffset: 5, webRoot: "dist", entry: "dist-e2e/e2e.js" },
  // Two databases of the same name in two projects (docs/adr/0055), told apart by their place.
  {
    prefix: "places-",
    file: "places.spec.ts",
    portOffset: 15,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    env: { PITRUS_E2E_SCENE: "same-names" },
  },
  { prefix: "manual-", file: "manual.spec.ts", portOffset: 40, webRoot: "dist", entry: "dist-e2e/e2e.js" },
  // The switchovers of a restored database, against the same development entry.
  { prefix: "switchovers-", file: "switchovers.spec.ts", portOffset: 80, webRoot: "dist", entry: "dist-e2e/e2e.js" },
  // A development server that calls one public host in clear (docs/adr/0034), which every page warns of.
  {
    prefix: "clear-",
    file: "clear-outbound.spec.ts",
    portOffset: 60,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    env: { PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS: "203.0.113.7", PITRUS_E2E_SCENE: "trials-only" },
  },
  // A server that refuses to start (docs/adr/0038): the origin over plain HTTP that the domain of a template is.
  {
    prefix: "refused-",
    file: "refused.spec.ts",
    portOffset: 70,
    webRoot: "dist",
    entry: "dist/main.js",
    env: { PITRUS_ORIGIN: "http://pitrus-0a1b2c-203-0-113-5.sslip.io" },
    every: true,
  },
  // The update of Pitrus from its interface (docs/adr/0058): a newer version waits, and the server is replaced by it.
  // Then that of an agent installed before (docs/adr/0059).
  {
    prefix: "update-",
    file: "update.spec.ts",
    portOffset: 55,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    env: {
      PITRUS_E2E_SCENE: "updates",
      PITRUS_VERSION: "1.2.0",
      PITRUS_AGENT_IMAGE: "registry.example.invalid/pitrus/agent:1.2.0",
    },
    every: true,
  },
  // Each screen in each language, none with a text left in English or past its place, against the development entry.
  {
    prefix: "screens-",
    file: "screens.spec.ts",
    portOffset: 90,
    webRoot: "dist",
    entry: "dist-e2e/e2e.js",
    every: true,
  },
] as const;

type Language = (typeof EVERY_LANGUAGE)[number];

/** The languages a suite runs in. */
export function languagesOf(suite: (typeof SUITES)[number]): readonly Language[] {
  return "every" in suite ? EVERY_LANGUAGE : LANGUAGES;
}

/** A project of Playwright: a suite in a language, against a server of its own. */
export interface Project {
  readonly name: string;
  /** The name of its suite: its file, without its extension. */
  readonly suite: string;
  readonly file: string;
  readonly locale: string;
  readonly port: number;
  /** Whether its tests start their servers themselves. */
  readonly startedByTests: boolean;
}

/** Every project, in the order of the suites. */
export const PROJECTS: readonly Project[] = SUITES.flatMap((suite) =>
  languagesOf(suite).map((language) => ({
    name: `${suite.prefix}${language.name}`,
    suite: suite.file.replace(".spec.ts", ""),
    file: suite.file,
    locale: language.locale,
    port: language.port + suite.portOffset,
    startedByTests: "startedByTests" in suite,
  })),
);

/** The variable by which e2e/run.ts names the projects to run, separated by commas. */
export const PROJECTS_OF_RUN = "PITRUS_E2E_PROJECTS";

/** The projects of this run: those e2e/run.ts chose, or all of them. */
export function projectsOfRun(): readonly Project[] {
  const chosen = process.env[PROJECTS_OF_RUN]?.split(",");
  return PROJECTS.filter(({ name }) => chosen?.includes(name) ?? true);
}

/** Where Playwright writes its report for e2e/run.ts, from the folder of the interface. */
export const RESULTS = "test-results/results.json";

/** The platform key of the fake platform of the procedures' server. */
export const PLATFORM_KEY = "e2e-platform-key-0123456789abcdefghij";

/** The suite of a project, from its name. */
function suiteOf(project: string): (typeof SUITES)[number] {
  return SUITES.find((suite) => suite.prefix !== "" && project.startsWith(suite.prefix)) ?? SUITES[0];
}

/** The language of a project, from its name. */
export function languageOf(project: string): Language {
  const name = project.slice(suiteOf(project).prefix.length);
  return EVERY_LANGUAGE.find((language) => language.name === name) ?? EVERY_LANGUAGE[0];
}

/** The port of the server of a project. */
export function portOf(project: string): number {
  return languageOf(project).port + suiteOf(project).portOffset;
}

/** The server of a project: its arguments of Node.js from the folder of the interface, its variables, its tool data. */
export function serverOf(project: string): { args: string[]; env: Record<string, string>; data: string } {
  const suite = suiteOf(project);
  const port = String(portOf(project));
  const data = `e2e/.data/${project}`;
  return {
    data,
    // It ends with what started it, even killed (e2e/while-parent-lives.ts): no port stays taken.
    args: ["--import", "./e2e/while-parent-lives.ts", `../server/${suite.entry}`],
    env: {
      PITRUS_ORIGIN: `http://localhost:${port}`,
      PITRUS_HOST: "127.0.0.1",
      PITRUS_PORT: port,
      PITRUS_DATABASE: `${data}/pitrus.sqlite`,
      PITRUS_SETUP_TOKEN: SETUP_TOKEN,
      PITRUS_WEB_ROOT: suite.webRoot,
      PITRUS_AGENT_IMAGE: "registry.example.invalid/pitrus/agent:e2e",
      PITRUS_E2E_PLATFORM_KEY: PLATFORM_KEY,
      ...("env" in suite ? suite.env : {}),
    },
  };
}

/**
 * Where the screenshots of the public site go (screenshots.spec.ts): the public folder of the site, served at /screens/,
 * or PITRUS_SCREENS_DIR.
 */
export const SCREENS_DIR =
  process.env.PITRUS_SCREENS_DIR ?? fileURLToPath(new URL("../../site/src/public/screens", import.meta.url));

/**
 * Where the sizes of the screenshots go, in CSS pixels, by screen: beside the site's configuration, which gives them to
 * its images, or into PITRUS_SCREENS_DIR with the pictures.
 */
export const SCREENS_SIZES =
  process.env.PITRUS_SCREENS_DIR === undefined
    ? fileURLToPath(new URL("../../site/.vitepress/screens.json", import.meta.url))
    : `${process.env.PITRUS_SCREENS_DIR}/screens.json`;

/**
 * The size of the window of the screenshots, in CSS pixels: tall enough for the tallest slide of the restore's
 * carousel under the top bar, its dialog in the middle of it.
 */
export const SCREENS_VIEWPORT = { width: 1280, height: 1000 };

/**
 * Has Playwright stop its servers when it is told to end (SIGTERM), as by turbo cancelling a task or a script stopping
 * the run, as it does when it is interrupted (SIGINT): otherwise they outlive it and keep their ports. For the main
 * process alone, called from a configuration, which the workers read too.
 */
export function stopServersOnTerm(): void {
  if (process.env.TEST_WORKER_INDEX === undefined) {
    process.once("SIGTERM", () => process.kill(process.pid, "SIGINT"));
  }
}
