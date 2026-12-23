import { spawn } from "node:child_process";
import { createServer, connect as connectSocket } from "node:net";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { RELAY_SCRIPT, relayComposeFile } from "./interface-round.js";
import { proxyComposeFile, proxyStarts } from "./proxy.js";

/** A free port of the machine. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (typeof address === "object" && address !== null) resolve(address.port);
        else reject(new Error("No port."));
      });
    });
  });
}

/** The first line a proxy answers to a CONNECT. */
function answerTo(port: number, target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connectSocket(port, "127.0.0.1", () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    socket.setEncoding("utf8");
    socket.once("data", (chunk: string) => {
      resolve(chunk.split("\r\n")[0] ?? "");
      socket.destroy();
    });
    socket.once("error", reject);
  });
}

describe("the tunnel to the storage", () => {
  it("opens a tunnel to port 443 only, and writes no host", async () => {
    const port = await freePort();
    const script = fileURLToPath(new URL("../receiver/proxy.mjs", import.meta.url));
    const child = spawn(process.execPath, [script, String(port)], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    try {
      for (let tries = 0; !output.includes("listening") && tries < 100; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await answerTo(port, "127.0.0.1:22")).toBe("HTTP/1.1 403 Forbidden");
      // A name that resolves nowhere: the tunnel says so, without the name.
      expect(await answerTo(port, "storage.example.invalid:443")).toBe("HTTP/1.1 502 Bad Gateway");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(proxyStarts(output.split("\n"))).toBe(1);
      expect(output).toContain('"event":"failed"');
      expect(output).not.toContain("example.invalid");
    } finally {
      child.kill();
    }
  });

  it("runs its script from the compose file, with every dollar kept", () => {
    const file = proxyComposeFile("pitrus-agent:test");
    expect(file).toContain('image: "pitrus-agent:test"');
    expect(file).toContain("networks: [dokploy-network]");
    expect(file).not.toContain("ports:");
  });
});

/** Runs the relay's script with an address and bodies, and gives what it printed and its exit code. */
function relay(address: string, bodies: readonly string[]): Promise<{ output: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", RELAY_SCRIPT], {
      env: { ...process.env, ADDRESS: address, BODIES: Buffer.from(JSON.stringify(bodies)).toString("base64") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (output += chunk));
    child.stderr.on("data", (chunk: string) => (output += chunk));
    child.on("close", (code) => {
      resolve({ output, code });
    });
  });
}

describe("the relay of the interface's alerts", () => {
  it("posts each body, and prints neither the address nor its token, even when it fails", async () => {
    const port = await freePort();
    const script = fileURLToPath(new URL("../receiver/receiver.mjs", import.meta.url));
    const receiver = spawn(process.execPath, [script, String(port)], { stdio: ["ignore", "pipe", "inherit"] });
    let received = "";
    receiver.stdout.setEncoding("utf8");
    receiver.stdout.on("data", (chunk: string) => {
      received += chunk;
    });
    try {
      for (let tries = 0; !received.includes("listening") && tries < 100; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const token = "relay-test-token-0123456789";
      const sent = await relay(`http://127.0.0.1:${String(port)}/alert/${token}`, ['{"kind":"agent-silent"}', "{}"]);
      expect(sent).toEqual({ output: "relayed 200\nrelayed 200\n", code: 0 });
      expect(received).toContain('"kind":"agent-silent"');

      const closed = await freePort();
      const failed = await relay(`http://127.0.0.1:${String(closed)}/alert/${token}`, ["{}"]);
      expect(failed.code).toBe(1);
      expect(failed.output).toMatch(/^not relayed: TypeError ECONNREFUSED\n$/u);
      expect(failed.output).not.toContain(token);
    } finally {
      receiver.kill();
    }
  });

  it("takes the address and the bodies from the job's environment, never from its file", () => {
    const file = relayComposeFile("pitrus-agent:test");
    expect(file).toContain('ADDRESS: "${ADDRESS}"');
    expect(file).toContain('BODIES: "${BODIES}"');
    expect(file).not.toContain("http://");
    expect(file).toContain("networks: [dokploy-network]");
  });
});
