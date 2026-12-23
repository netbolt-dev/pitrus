import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  AGENT_IMAGE,
  buildApplication,
  buildArgsOf,
  buildsToPrune,
  isBuildApplication,
  onRemoteServer,
  remoteBuilds,
  reusable,
  reuseMinutes,
  serverImage,
} from "./image.js";

const REVISION = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-12-20T12:00:00Z");
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe("the build of an image, one application per commit", () => {
  it("names the application of a commit, and recognizes only those", () => {
    expect(buildApplication(AGENT_IMAGE, REVISION)).toBe("shared-agent-image-0123456789ab");
    expect(isBuildApplication(AGENT_IMAGE, "shared-agent-image-0123456789ab")).toBe(true);
    for (const name of ["shared-agent-image", "shared-large-pg18", "shared-agent-image-0123456789abc", "s27-agent"]) {
      expect(isBuildApplication(AGENT_IMAGE, name)).toBe(false);
    }
  });

  it("reuses a done build while it is recent, and never a failed or running one", () => {
    expect(reusable({ status: "done", createdAt: ago(30) }, NOW, 120)).toBe(true);
    expect(reusable({ status: "done", createdAt: ago(121) }, NOW, 120)).toBe(false);
    expect(reusable({ status: "done", createdAt: ago(1) }, NOW, 0)).toBe(false);
    expect(reusable({ status: "error", createdAt: ago(1) }, NOW, 120)).toBe(false);
    expect(reusable({ status: "running", createdAt: ago(1) }, NOW, 120)).toBe(false);
    expect(reusable(undefined, NOW, 120)).toBe(false);
  });

  it("reads how long a build is reused, 120 minutes by default", () => {
    expect(reuseMinutes({})).toBe(120);
    expect(reuseMinutes({ PITRUS_LIVE_IMAGE_REUSE_MINUTES: "0" })).toBe(0);
    for (const wrong of ["-1", "1.5", "two", "1441"]) {
      expect(() => reuseMinutes({ PITRUS_LIVE_IMAGE_REUSE_MINUTES: wrong })).toThrow("PITRUS_LIVE_IMAGE_REUSE_MINUTES");
    }
  });

  it("deletes the applications of other commits built over two hours ago, never one building", () => {
    const build = (name: string, minutes: number, status = "done") => ({
      name,
      newest: { status, createdAt: ago(minutes) },
    });
    const builds = [
      build("current", 600),
      build("recent", 119),
      build("old", 121),
      build("failed", 300, "error"),
      build("building", 300, "running"),
      { name: "never", newest: undefined },
    ];
    expect(buildsToPrune(builds, "current", NOW)).toEqual(["old", "failed", "never"]);
    expect(buildsToPrune(builds, "old", NOW)).toEqual(["current", "failed", "never"]);
    // A run going on that reuses an old build keeps it, however old its last deployment.
    expect(buildsToPrune(builds, "current", NOW, new Set(["old", "never"]))).toEqual(["failed"]);
  });
});

describe("the agent's image", () => {
  it("holds every path its Dockerfile copies", () => {
    const dockerfile = readFileSync(fileURLToPath(new URL("../../agent/Dockerfile", import.meta.url)), "utf8");
    const copied = [...dockerfile.matchAll(/^COPY (?!--from)(.+) \S+$/gmu)].flatMap((match) =>
      (match[1] ?? "").split(" "),
    );
    expect(copied).toContain("LICENSE");
    for (const path of copied) {
      expect(
        AGENT_IMAGE.paths.some((kept) => path === kept || path.startsWith(`${kept}/`)),
        path,
      ).toBe(true);
    }
  });
});

describe("the builds on a remote server", () => {
  it("are applications of their own, never taken for those of the panel's server", () => {
    const remote = onRemoteServer(AGENT_IMAGE, "server-1");
    expect(remote.serverId).toBe("server-1");
    expect(buildApplication(remote, REVISION)).toBe("shared-agent-image-remote-0123456789ab");
    expect(isBuildApplication(AGENT_IMAGE, buildApplication(remote, REVISION))).toBe(false);
    expect(isBuildApplication(remote, buildApplication(AGENT_IMAGE, REVISION))).toBe(false);
    expect(isBuildApplication(remoteBuilds(AGENT_IMAGE), buildApplication(remote, REVISION))).toBe(true);
    expect(remoteBuilds(AGENT_IMAGE)).not.toHaveProperty("serverId");
  });
});

describe("the interface's image", () => {
  const agent = "shared-agent-image-0123456789ab-k3j2h1:latest";

  it("is built by applications of its own, never taken for the agent's", () => {
    const server = serverImage(agent);
    expect(buildApplication(server, REVISION)).toBe("shared-server-image-0123456789ab");
    expect(isBuildApplication(AGENT_IMAGE, buildApplication(server, REVISION))).toBe(false);
    expect(isBuildApplication(server, buildApplication(AGENT_IMAGE, REVISION))).toBe(false);
    expect(server.dockerfile).toBe("apps/server/Dockerfile");
  });

  it("takes the agent's image as a build argument, which a reused build must have had", () => {
    expect(buildArgsOf(AGENT_IMAGE, REVISION)).toBe(`PITRUS_REVISION=${REVISION}`);
    expect(buildArgsOf(serverImage(agent), REVISION)).toBe(`PITRUS_REVISION=${REVISION}\nPITRUS_AGENT_IMAGE=${agent}`);
    expect(buildArgsOf(remoteBuilds(serverImage(agent)), REVISION)).toBe(buildArgsOf(serverImage(agent), REVISION));
  });

  it("holds every path its Dockerfile copies", () => {
    const dockerfile = readFileSync(fileURLToPath(new URL("../../server/Dockerfile", import.meta.url)), "utf8");
    const copied = [...dockerfile.matchAll(/^COPY (?!--from)(.+) \S+$/gmu)].flatMap((match) =>
      (match[1] ?? "").split(" "),
    );
    for (const path of copied) {
      expect(
        serverImage(agent).paths.some((kept) => path === kept || path.startsWith(`${kept}/`)),
        path,
      ).toBe(true);
    }
  });
});
