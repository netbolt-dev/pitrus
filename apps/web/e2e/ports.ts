// The ports of Playwright's servers, checked when it reads its configuration, before it starts the first of them:
// another program that listens on one of them, on 127.0.0.1 or on ::1, ends the run at once, with the port and, as
// lsof reads it, the program. Without the check, a program on ::1 goes unseen: the servers listen on 127.0.0.1, where
// they start without a conflict, but localhost leads Playwright and the browser to ::1 first (on macOS), where
// Playwright waits 60 seconds for an answer from the other program, then gives up without a word. Playwright starts its
// servers one after the other, before globalSetup: only its configuration is read before the first one starts.
//
// A port is taken when a connection to it is accepted, which is what Playwright and the browser would meet: a test by
// binding the port would miss a program that listens on every address (:: or 0.0.0.0), since Node.js binds with
// SO_REUSEADDR, under which macOS lets a socket bind 127.0.0.1 or ::1 beside it.

import { execFile } from "node:child_process";
import { connect } from "node:net";
import { promisify } from "node:util";

import type { PlaywrightTestConfig } from "@playwright/test";

/** The addresses of localhost: the servers listen on the first, and localhost may lead to the second first. */
const LOOPBACK = ["127.0.0.1", "::1"] as const;

/** How long a probe waits for an answer: on the loopback, a port no program listens on refuses at once. */
const PROBE_TIMEOUT_MS = 3_000;

/** Set once the ports are free: the processes Playwright starts afterwards inherit it. */
const CHECKED = "PITRUS_E2E_PORTS_CHECKED";

/** A port of a server that another program already listens on, at one address of localhost. */
export interface TakenPort {
  readonly port: number;
  readonly address: (typeof LOOPBACK)[number];
}

/** A program that listens on a port, as lsof reads it. */
export interface Listener {
  readonly port: number;
  readonly pid: number;
  readonly command: string;
  /** Its working folder, when lsof can read it. */
  readonly folder?: string;
}

/** A file that lsof lists, with the process that holds it. */
interface LsofFile {
  readonly pid: number;
  readonly command: string;
  readonly name: string;
}

/**
 * Ends the run when another program already listens on the port of one of the configuration's servers, before
 * Playwright starts the first of them: called at the top level of the configuration. Once a run: the processes
 * Playwright starts afterwards (its workers, the loaders of its tests) read the configuration again, and would find its
 * own servers there. `startedByTests`: the ports of the servers the tests start themselves.
 */
export async function refuseTakenPorts(
  config: PlaywrightTestConfig,
  startedByTests: readonly number[] = [],
): Promise<void> {
  if (process.env[CHECKED] !== undefined) return;
  const taken = await takenPorts([...serverPorts(config), ...startedByTests]);
  if (taken.length > 0) {
    throw new Error(takenPortsMessage(taken, await listeners([...new Set(taken.map(({ port }) => port))])));
  }
  process.env[CHECKED] = "1";
}

/** The ports of the servers Playwright starts, given as a port or in an address: not those it may reuse. */
function serverPorts(config: PlaywrightTestConfig): number[] {
  return [config.webServer ?? []]
    .flat()
    .filter((server) => server.reuseExistingServer !== true)
    .flatMap((server) => {
      const port = server.port ?? (server.url === undefined ? undefined : Number(new URL(server.url).port));
      return port === undefined ? [] : [port];
    });
}

/** The ports another program already listens on, at each address of localhost. */
export async function takenPorts(ports: readonly number[]): Promise<TakenPort[]> {
  const probes = ports.flatMap((port) => LOOPBACK.map((address) => ({ port, address })));
  const answers = await Promise.all(probes.map(({ port, address }) => listening(address, port)));
  return probes.filter((_, index) => answers[index] === true);
}

/**
 * Whether a program listens on a port at an address: it accepts the connection, or holds it without an answer, as a
 * stopped program whose queue is full does. A refusal, or an address the machine lacks (::1 without IPv6), says no.
 */
function listening(address: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: address, port, timeout: PROBE_TIMEOUT_MS });
    const answer = (listens: boolean): void => {
      socket.destroy();
      resolve(listens);
    };
    socket.once("connect", () => {
      answer(true);
    });
    socket.once("timeout", () => {
      answer(true);
    });
    socket.once("error", () => {
      answer(false);
    });
  });
}

/** The programs that listen on these ports, with their working folder: none where lsof is missing or cannot read. */
export async function listeners(ports: readonly number[]): Promise<Listener[]> {
  const sockets = lsofFiles(await lsof(["-nP", "-w", `-iTCP:${ports.join(",")}`, "-sTCP:LISTEN", "-Fpcn"]));
  if (sockets.length === 0) return [];
  const pids = [...new Set(sockets.map(({ pid }) => pid))];
  const folders = new Map(
    lsofFiles(await lsof(["-a", "-w", "-d", "cwd", "-p", pids.join(","), "-Fpn"])).map(({ pid, name }) => [pid, name]),
  );
  const found = new Map<string, Listener>();
  for (const { pid, command, name } of sockets) {
    // The name of a listening socket is its address and port: 127.0.0.1:4301, [::1]:4301, *:4301.
    const port = Number(name.slice(name.lastIndexOf(":") + 1));
    if (!ports.includes(port)) continue;
    const folder = folders.get(pid);
    found.set(`${String(port)} ${String(pid)}`, { port, pid, command, ...(folder === undefined ? {} : { folder }) });
  }
  return [...found.values()];
}

/** The files of lsof's output for programs (-F): one line a field, the process first, then each file's name. */
export function lsofFiles(output: string): LsofFile[] {
  const files: LsofFile[] = [];
  let pid = 0;
  let command = "";
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) {
      pid = Number(value);
      command = "";
    } else if (line.startsWith("c")) {
      command = value;
    } else if (line.startsWith("n")) {
      files.push({ pid, command, name: value });
    }
  }
  return files;
}

/** What lsof prints: it ends with 1 when a selection finds nothing, its output still sound; missing, it prints none. */
async function lsof(args: readonly string[]): Promise<string> {
  try {
    return (await promisify(execFile)("lsof", args, { timeout: 5_000 })).stdout;
  } catch (error) {
    return error instanceof Error && "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
  }
}

/** The message of a run that cannot start: each taken port once, where it is taken, and the programs on it. */
export function takenPortsMessage(taken: readonly TakenPort[], programs: readonly Listener[]): string {
  const ports = [...new Set(taken.map(({ port }) => port))].sort((a, b) => a - b);
  const lines = ports.map((port) => {
    const addresses = taken.filter((entry) => entry.port === port).map(({ address }) => address);
    const names = programs.filter((program) => program.port === port).map(programName);
    const who = names.length > 0 ? names.join("; ") : "its program could not be read";
    return `  - port ${String(port)} on ${addresses.join(" and ")}: ${who}`;
  });
  const what =
    ports.length === 1
      ? "another program listens on one of their ports"
      : `other programs listen on ${String(ports.length)} of their ports`;
  return [
    `Playwright cannot start its servers: ${what}.`,
    ...lines,
    "Free these ports, then run the tests again.",
  ].join("\n");
}

/** A program, as the message names it: its command, its pid and its working folder. */
function programName(program: Listener): string {
  const folder = program.folder === undefined ? "" : ` in ${program.folder}`;
  return `${program.command} (pid ${String(program.pid)})${folder}`;
}
