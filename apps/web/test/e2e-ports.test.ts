import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createServer, type Server } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Listener, listeners, lsofFiles, refuseTakenPorts, takenPorts, takenPortsMessage } from "../e2e/ports.ts";

// The check of the ports of Playwright's servers (e2e/ports.ts), against servers of the test itself: a port another
// program listens on, at 127.0.0.1, at ::1 or at every address, and that program as lsof names it. The run that the
// check ends before its first server is tried by hand: a listener on [::1]:4393, then `pnpm --filter @pitrus/web e2e`.

const servers: Server[] = [];

/** A server of the test on a port of an address, a free one by default: its port. */
function listen(host: string, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ host, port }, () => {
      servers.push(server);
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : port);
    });
  });
}

async function closeAll(): Promise<void> {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
}

/** A port no program listens on, at the time of the call. */
async function freePort(): Promise<number> {
  const port = await listen("127.0.0.1");
  await closeAll();
  return port;
}

/** Whether the machine has ::1, which it lacks where IPv6 is off. */
const IPV6 = await listen("::1").then(
  async () => {
    await closeAll();
    return true;
  },
  () => false,
);

/** Whether lsof is on the machine: without it, the check names the ports alone. */
const LSOF = spawnSync("lsof", ["-v"], { stdio: "ignore" }).error === undefined;

// The tests that have lsof name a program: it reads every process of the machine, up to twice a test. 80 ms alone, 1.5 s
// at a load of 100, and more than the 5 s of Vitest beyond. The check itself ends each lsof at 5 s.
const READS_PROGRAMS = { timeout: 30_000 };

afterEach(closeAll);

describe("takenPorts", () => {
  it("finds a port another program listens on at 127.0.0.1, where the servers listen", async () => {
    const port = await listen("127.0.0.1");
    expect(await takenPorts([port])).toEqual([{ port, address: "127.0.0.1" }]);
  });

  it.skipIf(!IPV6)("finds a port another program listens on at ::1 alone, where localhost leads first", async () => {
    const port = await listen("::1");
    expect(await takenPorts([port])).toEqual([{ port, address: "::1" }]);
  });

  it.skipIf(!IPV6)(
    "finds a program that listens on every address at both, beside which a bind would pass",
    async () => {
      const port = await listen("::");
      expect(await takenPorts([port])).toEqual([
        { port, address: "127.0.0.1" },
        { port, address: "::1" },
      ]);
    },
  );

  it("leaves out a port no program listens on", async () => {
    expect(await takenPorts([await freePort()])).toEqual([]);
  });
});

describe("listeners", READS_PROGRAMS, () => {
  it.skipIf(!LSOF)("names the program on a port, its pid and its working folder", async () => {
    const port = await listen(IPV6 ? "::1" : "127.0.0.1");
    expect(await listeners([port])).toEqual([
      { port, pid: process.pid, command: expect.any(String) as string, folder: realpathSync(process.cwd()) },
    ]);
  });

  it("names none on a port no program listens on", async () => {
    expect(await listeners([await freePort()])).toEqual([]);
  });
});

describe("lsofFiles", () => {
  it("reads each file's name with the process that holds it", () => {
    const output = ["p64549", "cnode", "f32", "n[::1]:4394", "p207", "cPython", "f12", "tIPv6", "n*:4301"];
    expect(lsofFiles([...output, "f13", "tIPv4", "n127.0.0.1:4302", ""].join("\n"))).toEqual([
      { pid: 64549, command: "node", name: "[::1]:4394" },
      { pid: 207, command: "Python", name: "*:4301" },
      { pid: 207, command: "Python", name: "127.0.0.1:4302" },
    ]);
  });
});

describe("takenPortsMessage", () => {
  it("names each port once, in order, where it is taken, and its programs, or says they could not be read", () => {
    const taken = [
      { port: 4395, address: "::1" },
      { port: 4301, address: "127.0.0.1" },
      { port: 4301, address: "::1" },
    ] as const;
    const programs: Listener[] = [
      { port: 4301, pid: 12, command: "node", folder: "/work/other/site" },
      { port: 4301, pid: 34, command: "Python" },
    ];
    expect(takenPortsMessage(taken, programs)).toBe(
      [
        "Playwright cannot start its servers: other programs listen on 2 of their ports.",
        "  - port 4301 on 127.0.0.1 and ::1: node (pid 12) in /work/other/site; Python (pid 34)",
        "  - port 4395 on ::1: its program could not be read",
        "Free these ports, then run the tests again.",
      ].join("\n"),
    );
  });

  it("speaks of one port", () => {
    expect(takenPortsMessage([{ port: 4394, address: "::1" }], [])).toMatch(
      /^Playwright cannot start its servers: another program listens on one of their ports\.\n/u,
    );
  });
});

describe("refuseTakenPorts", READS_PROGRAMS, () => {
  beforeEach(() => {
    delete process.env.PITRUS_E2E_PORTS_CHECKED;
  });
  afterEach(() => {
    delete process.env.PITRUS_E2E_PORTS_CHECKED;
  });

  it("ends the run on the port of a server that another program listens on", async () => {
    const port = await listen("127.0.0.1");
    const url = `http://localhost:${String(port)}/api/status`;
    await expect(refuseTakenPorts({ webServer: [{ command: "serve", url }] })).rejects.toThrow(
      `port ${String(port)} on 127.0.0.1: `,
    );
    expect(process.env.PITRUS_E2E_PORTS_CHECKED).toBeUndefined();
  });

  it("reads a server given by its port, and leaves to Playwright a server it reuses", async () => {
    const port = await listen("127.0.0.1");
    await expect(refuseTakenPorts({ webServer: { command: "serve", port } })).rejects.toThrow(
      `port ${String(port)} on 127.0.0.1: `,
    );
    await expect(
      refuseTakenPorts({ webServer: { command: "serve", port, reuseExistingServer: true } }),
    ).resolves.toBeUndefined();
  });

  it("checks once by run: the processes Playwright starts afterwards find its own servers on the ports", async () => {
    const port = await freePort();
    const config = { webServer: [{ command: "serve", url: `http://localhost:${String(port)}/api/status` }] };
    await refuseTakenPorts(config);
    expect(process.env.PITRUS_E2E_PORTS_CHECKED).toBe("1");
    await listen("127.0.0.1", port);
    await expect(refuseTakenPorts(config)).resolves.toBeUndefined();
  });
});
