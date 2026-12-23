// The releases of Dokploy this adapter is verified against (architecture, section 7: Dokploy's API has no version,
// and an update may break Pitrus). A release outside the list is not refused: the person is warned.

import type { DokployClient } from "./client.js";
import { GENERATED_FROM } from "./generated/routes.js";

/** The releases of Dokploy the adapter's contract tests passed on. */
export const SUPPORTED_DOKPLOY_RELEASES: readonly string[] = Object.freeze([GENERATED_FROM]);

/** The release of a Dokploy panel, and whether the adapter supports it. */
export interface DokployVersion {
  readonly release: string;
  readonly supported: boolean;
}

/** Normalizes a release as Dokploy writes it (`0.31.12` or `v0.31.12`) to its tag. */
export function releaseTag(release: string): string {
  const trimmed = release.trim();
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

/** Whether the adapter supports a release of Dokploy. */
export function supportsRelease(release: string): boolean {
  return SUPPORTED_DOKPLOY_RELEASES.includes(releaseTag(release));
}

/** Reads the release of the panel (`settings.getDokployVersion`, which any key may read) and checks it. */
export async function readDokployVersion(client: DokployClient): Promise<DokployVersion> {
  const answer = await client.get("settings.getDokployVersion", {});
  if (typeof answer !== "string" || answer.length === 0) {
    throw new Error("Dokploy did not tell its release.");
  }
  const release = releaseTag(answer);
  return { release, supported: supportsRelease(release) };
}
