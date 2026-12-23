// The archive an image is built from: a `git archive` of a commit, so that it holds tracked files only, never the
// `.env` file nor a file git does not follow, and only the paths the image's Dockerfile copies.

import { execFileSync } from "node:child_process";

/** An archive of a commit, ready to be sent. */
export interface SourceArchive {
  /** The full commit hash the archive comes from. */
  readonly revision: string;
  /** The zip file. */
  readonly zip: Uint8Array<ArrayBuffer>;
  /** The paths of the files it holds. */
  readonly files: readonly string[];
  /** Whether the archive is of `HEAD` and the working tree has changes under its paths, which it leaves out. */
  readonly uncommittedChanges: boolean;
}

/** A file an archive must never hold: an environment file, whichever folder it is in. */
export function isForbiddenFile(path: string): boolean {
  const name = path.split("/").at(-1) ?? path;
  return name === ".env" || (name.startsWith(".env.") && name !== ".env.example");
}

const git = (args: readonly string[], cwd?: string): Buffer =>
  execFileSync("git", [...args], { cwd, maxBuffer: 512 * 1024 * 1024 });

/**
 * Archives the given paths of a commit (`HEAD` by default), relative to the root of the repository, as a zip file.
 * Refuses an archive that would hold an environment file, which git's own rules should already keep out of every
 * commit.
 */
export function archiveCommit(paths: readonly string[], commit = "HEAD", from?: string): SourceArchive {
  // Paths are the repository's, whichever folder the tool runs from.
  const cwd = git(["rev-parse", "--show-toplevel"], from).toString("utf8").trim();
  const revision = git(["rev-parse", "--verify", `${commit}^{commit}`], cwd)
    .toString("utf8")
    .trim();
  const files = git(["ls-tree", "-r", "--name-only", "-z", revision, "--", ...paths], cwd)
    .toString("utf8")
    .split("\0")
    .filter((file) => file.length > 0);
  if (files.length === 0) {
    throw new Error("The archive would be empty: none of its paths is in the commit.");
  }
  const forbidden = files.filter(isForbiddenFile);
  if (forbidden.length > 0) {
    throw new Error(`The commit holds an environment file: ${forbidden.join(", ")}. Nothing is sent.`);
  }
  const zip = git(["archive", "--format=zip", revision, "--", ...paths], cwd);
  const head = git(["rev-parse", "HEAD"], cwd).toString("utf8").trim();
  const status =
    head === revision
      ? git(["status", "--porcelain", "--", ...paths], cwd)
          .toString("utf8")
          .trim()
      : "";
  return { revision, zip: Uint8Array.from(zip), files, uncommittedChanges: status.length > 0 };
}
