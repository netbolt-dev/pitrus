// A tunnel between the agent and the storage, for the trial of S20 on the test Dokploy (docs/adr/0023): the agent
// reaches the bucket through it (`HTTPS_PROXY`, with `NODE_USE_ENV_PROXY=1`), so that the trial cuts the storage off
// a running agent by stopping this service through Dokploy, and gives it back by starting it. It runs on the agent's
// image, as a compose service of the test project on dokploy-network, never exposed.
//
// It answers `CONNECT host:443` only, and copies bytes both ways: TLS goes from the agent to the storage, which this
// tunnel never reads. Each tunnel writes one line, without the host: `pitrus-proxy {"time":"...","event":"open"}`, or
// `failed` when the storage cannot be reached.
// Plain JavaScript, run by Node.js without a build: node proxy.mjs [port]
import { createServer } from "node:http";
import { connect } from "node:net";

const port = Number(process.argv[2] ?? 3128);

const line = (event) =>
  process.stdout.write(`pitrus-proxy ${JSON.stringify({ time: new Date().toISOString(), event })}\n`);

const server = createServer((_request, response) => {
  response.writeHead(405, { "content-type": "text/plain" }).end("CONNECT only\n");
});

server.on("connect", (request, client, head) => {
  const match = /^([A-Za-z0-9.-]+):443$/u.exec(request.url ?? "");
  if (match === null) {
    client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const upstream = connect(443, match[1], () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
    line("open");
  });
  const close = () => {
    upstream.destroy();
    client.destroy();
  };
  upstream.on("error", () => {
    line("failed");
    if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    close();
  });
  client.on("error", close);
});

server.listen(port, () => {
  process.stdout.write(`pitrus-proxy listening on ${String(port)}\n`);
});
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 2_000).unref();
  });
}
