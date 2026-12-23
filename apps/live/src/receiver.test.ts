import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseReceived, receiverComposeFile, tokenDigest } from "./receiver.js";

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

describe("the receiver", () => {
  it("writes one line per request, with the digest of its token and a JSON body", async () => {
    const port = await freePort();
    const script = fileURLToPath(new URL("../receiver/receiver.mjs", import.meta.url));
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
      const base = `http://127.0.0.1:${String(port)}`;
      expect((await fetch(`${base}/heartbeat/s3cr3t-token`)).status).toBe(200);
      const alert = { agent: "a", kind: "log-gap", message: "The database's log has a gap." };
      const posted = await fetch(`${base}/alert/other-token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(alert),
      });
      expect(posted.status).toBe(200);
      // The answer may arrive before the line, which comes through another pipe.
      await expect.poll(() => parseReceived(output.split("\n")).length, { timeout: 4000 }).toBeGreaterThanOrEqual(2);
      const received = parseReceived(output.split("\n"));
      expect(received.map(({ method, channel, token }) => ({ method, channel, token }))).toEqual([
        { method: "GET", channel: "heartbeat", token: tokenDigest("s3cr3t-token") },
        { method: "POST", channel: "alert", token: tokenDigest("other-token") },
      ]);
      expect(received[1]?.body).toEqual(alert);
      expect(output).not.toContain("s3cr3t-token");
    } finally {
      child.kill("SIGTERM");
    }
  });

  it("runs on the given image, on dokploy-network, with its script inline", () => {
    const file = receiverComposeFile("shared-agent-image-abc123:latest");
    expect(file).toContain('image: "shared-agent-image-abc123:latest"');
    expect(file).toContain("networks: [dokploy-network]");
    expect(file).toContain("pitrus-receiver listening");
    expect(file).not.toContain("ports:");
    expect(file).toContain("$${String(port)}");
    expect(file.replaceAll("$$", "")).not.toContain("$");
  });
});
