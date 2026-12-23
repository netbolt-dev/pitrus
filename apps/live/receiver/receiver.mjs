// A receiver of heartbeats and alerts for the tests on the test Dokploy: it stands for a
// service of the Healthchecks kind and for an alert channel. It runs on the agent's image, as a compose service of
// the test project on dokploy-network, never exposed; the tests read what it received in its container's logs,
// through Dokploy's API.
//
// Every request to /<channel>/<token> gets 200 and one line in the logs:
//   pitrus-receiver {"time":"...","method":"GET","channel":"heartbeat","token":"<12 hex>","bytes":0}
// The token is never written: only the first 12 hexadecimal characters of its SHA-256, which a test computes too. A
// JSON body of at most 16 KiB is written as `body`, so that a test reads an alert's fields; any other body, by its
// size alone. Plain JavaScript, run by Node.js without a build: node receiver.mjs [port]
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const MAX_BODY = 16 * 1024;
const port = Number(process.argv[2] ?? 8080);

/** The first 12 hexadecimal characters of the SHA-256 of a token. */
const tokenDigest = (token) => createHash("sha256").update(token).digest("hex").slice(0, 12);

const server = createServer((request, response) => {
  const chunks = [];
  let bytes = 0;
  request.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes <= MAX_BODY) chunks.push(chunk);
  });
  request.on("end", () => {
    const [channel = "", ...rest] = (request.url ?? "/").split("?")[0].split("/").filter(Boolean);
    const line = {
      time: new Date().toISOString(),
      method: request.method,
      channel,
      token: tokenDigest(rest.join("/")),
      bytes,
    };
    if (bytes > 0 && bytes <= MAX_BODY && (request.headers["content-type"] ?? "").startsWith("application/json")) {
      try {
        line.body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        line.body = "not JSON";
      }
    }
    process.stdout.write(`pitrus-receiver ${JSON.stringify(line)}\n`);
    response.writeHead(200, { "content-type": "text/plain" }).end("OK\n");
  });
});

server.listen(port, () => {
  process.stdout.write(`pitrus-receiver listening on ${String(port)}\n`);
});
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}
