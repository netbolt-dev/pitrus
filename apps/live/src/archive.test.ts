import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseEnvFile } from "./access.js";
import { archiveCommit, isForbiddenFile } from "./archive.js";

const folders: string[] = [];

/** A repository of its own, with a commit of the given files. */
function repository(files: Record<string, string>): string {
  const folder = mkdtempSync(join(tmpdir(), "pitrus-live-"));
  folders.push(folder);
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: folder });
  };
  git("init", "--quiet");
  for (const [path, content] of Object.entries(files)) {
    execFileSync("mkdir", ["-p", join(folder, path, "..")]);
    writeFileSync(join(folder, path), content);
  }
  git("add", "--force", ".");
  git("commit", "--quiet", "--no-verify", "-m", "files");
  return folder;
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the archive of a commit", () => {
  it("holds the committed files of its paths alone", () => {
    const folder = repository({ "a/one.txt": "1", "b/two.txt": "2", "c.txt": "3" });
    writeFileSync(join(folder, "a/untracked.txt"), "never sent");
    const archive = archiveCommit(["a", "c.txt"], "HEAD", folder);
    expect(archive.files).toEqual(["a/one.txt", "c.txt"]);
    expect(archive.revision).toMatch(/^[0-9a-f]{40}$/u);
    expect(archive.uncommittedChanges).toBe(true);
    // A zip file: its local headers name the files, and nothing else.
    const names = Buffer.from(archive.zip).toString("latin1");
    expect(names).toContain("a/one.txt");
    expect(names).not.toContain("untracked");
    expect(names).not.toContain("two.txt");
  });

  it("refuses a commit that holds an environment file, and sends nothing", () => {
    const folder = repository({ "a/.env": "SECRET=1", "a/one.txt": "1" });
    expect(() => archiveCommit(["a"], "HEAD", folder)).toThrow(/environment file: a\/\.env\./u);
  });

  it("tells environment files from their example", () => {
    expect(isForbiddenFile(".env")).toBe(true);
    expect(isForbiddenFile("apps/x/.env.local")).toBe(true);
    expect(isForbiddenFile(".env.example")).toBe(false);
    expect(isForbiddenFile("docs/env.md")).toBe(false);
  });
});

describe("the .env file", () => {
  it("reads unquoted and quoted values", () => {
    const values = parseEnvFile("# comment\nA=1\nB='two words'\nC=\"x\"\n lower=no\n");
    expect([...values]).toEqual([
      ["A", "1"],
      ["B", "two words"],
      ["C", "x"],
    ]);
  });
});
