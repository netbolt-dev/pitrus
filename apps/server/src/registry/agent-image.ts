// The version of an agent (docs/adr/0059): its image's tag, and whether the image this interface installs replaces it.
import { newer, versionNumbers } from "../update/releases.js";

/** The tag of an image, its version for a release: what follows the last colon after the last slash. */
export function imageTag(image: string): string | undefined {
  const [name = ""] = image.split("@");
  const last = name.slice(name.lastIndexOf("/") + 1);
  const colon = last.lastIndexOf(":");
  return colon < 0 ? undefined : last.slice(colon + 1);
}

/**
 * The image an agent can be updated to: the one this interface installs, unless the agent runs it already. Between two
 * releases, only a later one is an update: an interface put back to an earlier version never takes its agents back.
 */
export function offeredImage(current: string, installed: string | undefined): string | undefined {
  if (installed === undefined || installed === current) return undefined;
  const [from = "", to = ""] = [imageTag(current), imageTag(installed)];
  const releases = versionNumbers(from) !== undefined && versionNumbers(to) !== undefined;
  return releases && !newer(to, from) ? undefined : installed;
}
