// The latest release of Pitrus, read from CHANGELOG.md as release-please writes it: the home page says its version
// and date, and its first button installs Pitrus only once there is one to install.

export interface Release {
  /** Its version, without a leading "v": "0.1.0". */
  readonly version: string;
  /** Its date, in ISO form: "2027-01-05". */
  readonly date: string;
}

/**
 * The heading of a release in the changelog: `## [0.1.0](<link to the comparison>) (2027-01-05)`, or without the link,
 * `## 0.1.0 (2027-01-05)`. The latest comes first.
 */
const RELEASE_HEADING = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\([^)\s]*\))?\s+\((\d{4}-\d{2}-\d{2})\)/mu;

/** The latest release the changelog lists, or undefined before the first. */
export function latestRelease(changelog: string): Release | undefined {
  const match = RELEASE_HEADING.exec(changelog);
  if (match === null) return undefined;
  const [, version = "", date = ""] = match;
  return { version, date };
}
