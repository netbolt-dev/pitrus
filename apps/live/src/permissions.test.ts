import { describe, expect, it } from "vitest";

import { parsePermissions } from "./permissions.js";

const USER = {
  userId: "member",
  accessedProjects: ["prototype", "test-project"],
  accessedEnvironments: [],
  accessedServices: ["prototype-agent"],
  accessedGitProviders: [],
  accessedServers: [],
  canCreateProjects: false,
  canCreateServices: true,
  canDeleteProjects: false,
  canDeleteServices: true,
  canAccessToDocker: false,
  canAccessToTraefikFiles: false,
  canAccessToAPI: true,
  canAccessToSSHKeys: false,
  canAccessToGitProviders: false,
  canDeleteEnvironments: false,
  canCreateEnvironments: false,
  email: "not read",
};

describe("the member's permissions", () => {
  it("are read as they are, every list and flag", () => {
    const permissions = parsePermissions(USER, "test-project");
    expect(permissions.id).toBe("member");
    expect(permissions.accessedProjects).toEqual(["prototype", "test-project"]);
    expect(permissions.canCreateServices).toBe(true);
    expect(Object.keys(permissions)).not.toContain("email");
  });

  it("are refused when a field is missing or of another type, never taken for empty or false", () => {
    const { accessedProjects: _projects, ...missing } = USER;
    expect(() => parsePermissions(missing, "test-project")).toThrow(/another shape \(accessedProjects\)/u);
    expect(() => parsePermissions({ ...USER, canAccessToAPI: "true" }, "test-project")).toThrow(
      /another shape \(canAccessToAPI\)/u,
    );
    expect(() => parsePermissions({ ...USER, accessedServices: { list: [] } }, "test-project")).toThrow(
      /another shape \(accessedServices\)/u,
    );
  });

  it("are refused when they do not open the test project", () => {
    expect(() => parsePermissions(USER, "another-project")).toThrow("do not open the test project");
  });
});
