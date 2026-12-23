import { describe, expect, it } from "vitest";

import { liveServerName, pickServer, serverSecrets } from "./server.js";

describe("the trial's remote server", () => {
  it("is the panel's own server without PITRUS_LIVE_SERVER, or when it is empty", () => {
    expect(liveServerName({})).toBeUndefined();
    expect(liveServerName({ PITRUS_LIVE_SERVER: "  " })).toBeUndefined();
    expect(liveServerName({ PITRUS_LIVE_SERVER: " second " })).toBe("second");
  });

  it("is the one active deploy server of its name", () => {
    const servers = [
      { serverId: "s-build", name: "second", serverType: "build", serverStatus: "active" },
      { serverId: "s-deploy", name: "second", serverType: "deploy", serverStatus: "active" },
      { serverId: "s-other", name: "other", serverType: "deploy", serverStatus: "active" },
    ];
    expect(pickServer(servers, "second")).toBe("s-deploy");
    expect(() => pickServer(servers, "missing")).toThrow(/names 0 deploy servers/u);
    expect(() => pickServer([...servers, { serverId: "s-2", name: "second", serverType: "deploy" }], "second")).toThrow(
      /names 2 deploy servers/u,
    );
    expect(() => pickServer([{ serverId: "s", name: "second", serverStatus: "inactive" }], "second")).toThrow(
      /not active/u,
    );
  });
});

describe("the secrets of a remote server", () => {
  it("are its monitoring agent's token and its address, from the server's row a database gives", () => {
    const found = serverSecrets({
      serverId: "s1",
      name: "second",
      ipAddress: "192.0.2.10",
      agentConfig: { url: "https://panel.invalid/api/agent/metrics", token: "a-token-of-the-monitoring", interval: 60 },
    });
    expect(found).toEqual([
      { what: "the remote server's monitoring token", value: "a-token-of-the-monitoring" },
      { what: "the remote server's address", value: "192.0.2.10" },
    ]);
  });

  it("leave out what the row does not give", () => {
    expect(serverSecrets({ serverId: "s1", ipAddress: "", agentConfig: { token: "" } })).toEqual([]);
    expect(serverSecrets({ serverId: "s1" })).toEqual([]);
  });
});
