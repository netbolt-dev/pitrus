// How the engine runs the client tools of PostgreSQL in the agent: `pg_receivewal`, `pg_basebackup`, `psql` and
// `pg_isready`, from the image's PostgreSQL 19. A port, because the tests run the tools in a container next to the
// databases while the agent runs them as its own children (docs/adr/0013-postgresql-engine.md).

import { spawn } from "node:child_process";
import { join } from "node:path";
import { Readable } from "node:stream";

/** The client tools the engine runs in the agent. */
export type PostgresTool = "pg_basebackup" | "pg_isready" | "pg_receivewal" | "psql";

/** How a tool ended. */
export interface ToolExit {
  /** The exit code, or `undefined` if a signal ended the tool. */
  readonly code: number | undefined;
  /** The end of what the tool wrote to its standard error. */
  readonly stderr: string;
}

/** A tool running. */
export interface RunningTool {
  /** What the tool writes to its standard output. */
  readonly stdout: ReadableStream<Uint8Array>;
  /** Settles when the tool has exited. */
  readonly exit: Promise<ToolExit>;
  /** Asks the tool to stop (SIGTERM): `pg_receivewal` then closes its files cleanly. */
  interrupt(): void;
}

/**
 * Runs a tool with arguments and environment variables. The variables are the whole environment of the tool, besides
 * what the runner needs to find it: the agent's own variables, which hold its keys, never reach a tool. Passwords
 * travel in `PGPASSWORD`, never in the arguments, which any process of the machine can read.
 */
export type ToolRunner = (
  tool: PostgresTool,
  args: readonly string[],
  environment: Readonly<Record<string, string>>,
) => RunningTool;

/** How much of a tool's standard error is kept for an error message. */
export const STDERR_TAIL = 8192;

/** Keeps the end of a text stream, at most `limit` characters. */
export class TextTail {
  #text = "";

  constructor(private readonly limit = STDERR_TAIL) {}

  append(chunk: string): void {
    this.#text = (this.#text + chunk).slice(-this.limit);
  }

  get text(): string {
    return this.#text;
  }
}

/** What the agent's tools are found by: the folder of the PostgreSQL tools, or the agent's PATH. */
export interface LocalToolsOptions {
  /** The folder that holds the tools; by default, they are looked up in the PATH. */
  readonly directory?: string;
}

/** Runs the tools as children of the agent's process. */
export function localTools(options: LocalToolsOptions = {}): ToolRunner {
  return (tool, args, environment) => {
    const command = options.directory === undefined ? tool : join(options.directory, tool);
    const child = spawn(command, [...args], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC", ...environment },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderr = new TextTail();
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr.append(chunk);
    });
    const exit = new Promise<ToolExit>((resolve) => {
      child.on("error", (error) => {
        stderr.append(`${error.message}\n`);
      });
      child.on("close", (code) => {
        resolve({ code: code ?? undefined, stderr: stderr.text });
      });
    });
    return {
      stdout: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      exit,
      interrupt() {
        child.kill("SIGTERM");
      },
    };
  };
}

/**
 * Reads a tool's standard output as text, and fails with its standard error if it exits with another code than 0. The
 * tool is interrupted once `timeoutMs` passes, or once `signal` aborts: it then fails.
 */
export async function runToText(
  tools: ToolRunner,
  tool: PostgresTool,
  args: readonly string[],
  environment: Readonly<Record<string, string>>,
  { timeoutMs, signal }: { readonly timeoutMs?: number | undefined; readonly signal?: AbortSignal | undefined } = {},
): Promise<string> {
  const running = tools(tool, args, environment);
  const interrupt = (): void => {
    running.interrupt();
  };
  const timer = timeoutMs === undefined ? undefined : setTimeout(interrupt, timeoutMs);
  signal?.addEventListener("abort", interrupt, { once: true });
  if (signal?.aborted === true) interrupt();
  try {
    const output = await new Response(running.stdout).text();
    const { code, stderr } = await running.exit;
    if (code !== 0) {
      throw new ToolError(tool, code, stderr, environment);
    }
    return output;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", interrupt);
  }
}

/**
 * A text a tool wrote, with the password it was run with masked: libpq never writes it, but should a tool ever echo
 * it, no error carries it further.
 */
export function maskedOutput(text: string, environment: Readonly<Record<string, string>>): string {
  const password = environment.PGPASSWORD ?? "";
  return password.length === 0 ? text : text.replaceAll(password, "********");
}

/**
 * A tool that ended with an error. Its message holds the end of the tool's standard error, with the password of the
 * environment it was run with masked.
 */
export class ToolError extends Error {
  readonly stderr: string;

  constructor(
    readonly tool: PostgresTool,
    readonly code: number | undefined,
    stderr: string,
    environment: Readonly<Record<string, string>>,
  ) {
    const shown = maskedOutput(stderr, environment);
    super(
      `${tool} ${code === undefined ? "was stopped by a signal" : `exited with code ${String(code)}`}` +
        (shown.trim().length > 0 ? `: ${shown.trim()}` : "."),
    );
    this.name = "ToolError";
    this.stderr = shown;
  }
}
