// The member's permissions, as `user.get` gives them and `user.assignPermissions` takes them back. That route replaces
// every list and every flag at once: what the tools write back is what they read, one list changed. A field missing or
// of another type is refused, never taken for empty or false: a release of Dokploy that renamed or nested one would
// otherwise take from the member, without an error, its access to the prototype's project or its rights.

import type { Json } from "./dokploy.js";

const LISTS = [
  "accessedProjects",
  "accessedEnvironments",
  "accessedServices",
  "accessedGitProviders",
  "accessedServers",
] as const;

const FLAGS = [
  "canCreateProjects",
  "canCreateServices",
  "canDeleteProjects",
  "canDeleteServices",
  "canAccessToDocker",
  "canAccessToTraefikFiles",
  "canAccessToAPI",
  "canAccessToSSHKeys",
  "canAccessToGitProviders",
  "canDeleteEnvironments",
  "canCreateEnvironments",
] as const;

/** The member's permissions, as `user.assignPermissions` takes them. */
export type Permissions = { readonly id: string } & Readonly<Record<(typeof LISTS)[number], string[]>> &
  Readonly<Record<(typeof FLAGS)[number], boolean>>;

/**
 * Reads the member's permissions from `user.get`, refusing any field missing or of another type, and permissions
 * that do not open the test project (`testProjectId`) to the member: those are no permissions to write back.
 */
export function parsePermissions(user: Json, testProjectId: string): Permissions {
  const wrong: string[] = [];
  const id = user.userId;
  if (typeof id !== "string" || id.length === 0) wrong.push("userId");
  const lists: Record<string, string[]> = {};
  for (const name of LISTS) {
    const value = user[name];
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) lists[name] = value;
    else wrong.push(name);
  }
  const flags: Record<string, boolean> = {};
  for (const name of FLAGS) {
    const value = user[name];
    if (typeof value === "boolean") flags[name] = value;
    else wrong.push(name);
  }
  if (wrong.length > 0) {
    throw new Error(
      `user.get gives the member's permissions in another shape (${wrong.join(", ")}): nothing is written back.`,
    );
  }
  if (!(lists.accessedProjects ?? []).includes(testProjectId)) {
    throw new Error("The member's permissions do not open the test project: nothing is written back.");
  }
  return { id: id as string, ...lists, ...flags } as Permissions;
}
