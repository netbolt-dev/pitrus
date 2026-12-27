// Pitrus itself, for the trials of the interface on the test Dokploy: the server built from the workspace
// (apps/server/dist, which serves apps/web/dist), run on localhost with a fresh tool data in a temporary folder, and
// the agent's image built from the commit. Its output is kept, so that a trial can check that no secret shows in it.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { readTestAccess } from "./access.js";
import { sleep } from "./dokploy.js";
import { creationLockFolder } from "./run-lock.js";

/** The server's entry, built by the script that runs the trial. */
const SERVER = fileURLToPath(new URL("../../server/dist/main.js", import.meta.url));

/** A free port of localhost. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") reject(new Error("No port was given."));
        else resolve(address.port);
      });
    });
  });
}

export class PitrusServer {
  /** Every line the server wrote, on its output and its errors. */
  readonly output: string[] = [];

  #process: ChildProcess | undefined;
  readonly #port: number;
  readonly #folder: string;

  private constructor(
    port: number,
    /** The token of the first visit. */
    readonly setupToken: string,
    folder: string,
  ) {
    this.#port = port;
    this.#folder = folder;
  }

  /** Starts a fresh installation, and waits until it answers. */
  static async start(agentImage: string): Promise<PitrusServer> {
    const folder = await mkdtemp(join(tmpdir(), "pitrus-live-"));
    const server = new PitrusServer(await freePort(), randomBytes(24).toString("hex"), folder);
    await server.#run(agentImage);
    return server;
  }

  /** Its address, the same through a restart. */
  get origin(): string {
    return `http://localhost:${String(this.#port)}`;
  }

  /**
   * Starts it again on the same tool data, installing another version of the agent, as an update of Pitrus does
   * (docs/adr/0058): it forgets the keys it held.
   */
  async restart(agentImage: string): Promise<void> {
    await this.#end();
    await this.#run(agentImage);
  }

  async #run(agentImage: string): Promise<void> {
    // The test Dokploy answers over plain http on its public address: the server may call that host in clear, and
    // no other (docs/adr/0034). Its interface says so on every page.
    const panel = new URL(readTestAccess().url);
    const child = spawn(process.execPath, [SERVER], {
      env: {
        PATH: process.env.PATH,
        PITRUS_ORIGIN: this.origin,
        PITRUS_HOST: "127.0.0.1",
        PITRUS_PORT: String(this.#port),
        PITRUS_DATABASE: join(this.#folder, "pitrus.sqlite"),
        PITRUS_SETUP_TOKEN: this.setupToken,
        PITRUS_AGENT_IMAGE: agentImage,
        // Its creations go one at a time with those of the trials beside it (docs/adr/0014).
        PITRUS_DOKPLOY_CREATION_LOCK: creationLockFolder(),
        ...(panel.protocol === "http:" ? { PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS: panel.hostname } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#process = child;
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => this.output.push(...chunk.split("\n").filter((line) => line !== "")));
    }
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (child.exitCode !== null) {
        throw new Error(`The server stopped as it started:\n${this.output.slice(-20).join("\n")}`);
      }
      const answered = await fetch(`${this.origin}/api/status`).then(
        (response) => response.ok,
        () => false,
      );
      if (answered) return;
      await sleep(500);
    }
    await this.stop();
    throw new Error("The server did not answer within 30 seconds.");
  }

  /** Stops the server, and deletes its tool data. */
  async stop(): Promise<void> {
    await this.#end();
    await rm(this.#folder, { recursive: true, force: true });
  }

  async #end(): Promise<void> {
    const child = this.#process;
    if (child?.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(10_000)]);
    // Read again: the process may have ended meanwhile.
    if ((child.exitCode as number | null) === null) {
      child.kill("SIGKILL");
      await exited;
    }
  }
}
