// What a run checks before it deploys anything (S27): that both keys answer, that the member sees the
// test project and the prototype's and may create and delete services there, that the release of Dokploy is one the
// adapter supports, that the test bucket answers under the run's folder, and that Dokploy still gives as many lines of
// logs as the tools ask (`MAX_LOG_LINES`). It fails naming every problem at once, never a secret, so that a run that
// would fail for want of access fails in seconds, not after an hour.

import { DokployError, supportsRelease } from "@pitrus/platform-dokploy";

import { type LiveClient, type TestAccess, TEST_PROJECT } from "./access.js";
import { bucketStorage, stepBucketPrefix } from "./bucket.js";
import { MAX_LOG_LINES } from "./compose.js";
import { memberPermissions } from "./databases.js";
import { records } from "./dokploy.js";
import { stepWord } from "./step.js";

/** The prototype's project, which the member keeps beside the test project. */
export const PROTOTYPE_PROJECT = "walback-prototype";

/** How Dokploy answered a `tail`: taken (the call failed later, on the missing container), or refused as too large. */
export type TailAnswer = "taken" | "refused";

/** Reads Dokploy's answer to a `tail` from the error of a call on a container that does not exist. */
export function tailAnswer(error: unknown): TailAnswer {
  // tRPC checks the input before the procedure looks for the service: a `tail` too large is refused with 400 first.
  // The probe changes nothing else in its input, so any 400 is the tail's: Dokploy no longer always says why, and
  // answers "Input validation failed" alone.
  return error instanceof DokployError && error.status === 400 ? "refused" : "taken";
}

/** Asks `compose.readLogs` for `tail` lines of a container that does not exist, and reads whether `tail` was taken. */
async function askTail(member: LiveClient, tail: number): Promise<TailAnswer> {
  try {
    await member.get("compose.readLogs", { composeId: "pitrus-preflight", containerId: "pitrus-preflight", tail });
    return "taken";
  } catch (error) {
    return tailAnswer(error);
  }
}

/** One finding of the checks: what holds, or a problem. */
export interface Finding {
  readonly ok: boolean;
  readonly what: string;
}

/** The problems of the findings, as one error, or nothing. */
export function problemsOf(findings: readonly Finding[]): Error | undefined {
  const problems = findings.filter((finding) => !finding.ok).map((finding) => `- ${finding.what}`);
  return problems.length === 0
    ? undefined
    : new Error(`The run does not start, nothing was deployed:\n${problems.join("\n")}`);
}

/** Checks what a run needs before it deploys anything; returns what it found, and fails naming every problem. */
export async function preflight(
  access: TestAccess,
  owner: LiveClient,
  member: LiveClient,
  prefix: string,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const check = async (what: string, probe: () => Promise<string | undefined>): Promise<void> => {
    try {
      const problem = await probe();
      findings.push(problem === undefined ? { ok: true, what } : { ok: false, what: `${what}: ${problem}` });
    } catch (error) {
      findings.push({ ok: false, what: `${what}: ${error instanceof Error ? error.message : String(error)}` });
    }
  };
  await check("the owner's key answers", async () => {
    await owner.get("project.all", {});
    return undefined;
  });
  await check(`the member sees ${TEST_PROJECT} and ${PROTOTYPE_PROJECT}`, async () => {
    const projects = records(await member.get("project.all", {}));
    const names = projects.map((project) => String(project.name));
    const missing = [TEST_PROJECT, PROTOTYPE_PROJECT].filter((name) => !names.includes(name));
    if (missing.length > 0) return `it does not see ${missing.join(", ")}`;
    const test = projects.find((project) => project.name === TEST_PROJECT);
    return records(test?.environments).length === 0 ? `${TEST_PROJECT} has no environment` : undefined;
  });
  await check("the member may create and delete services", async () => {
    const permissions = await memberPermissions(member);
    const missing = (["canCreateServices", "canDeleteServices"] as const).filter((flag) => !permissions[flag]);
    return missing.length === 0 ? undefined : `${missing.join(" and ")} off`;
  });
  await check("Dokploy's release is one the adapter supports", async () => {
    const release = await member.get("settings.getDokployVersion", {});
    if (typeof release !== "string") return "Dokploy does not tell its release";
    return supportsRelease(release) ? undefined : `${release} is not supported`;
  });
  await check(`compose.readLogs gives ${String(MAX_LOG_LINES)} lines, no more`, async () => {
    const [most, beyond] = [await askTail(member, MAX_LOG_LINES), await askTail(member, MAX_LOG_LINES + 1)];
    if (most === "refused") return `Dokploy refuses ${String(MAX_LOG_LINES)} lines: MAX_LOG_LINES is too large`;
    if (beyond === "taken") console.log(`Dokploy now takes more than ${String(MAX_LOG_LINES)} lines of logs.`);
    return undefined;
  });
  const bucket = access.bucket;
  if (bucket !== undefined) {
    await check(`the test bucket answers under ${stepBucketPrefix(stepWord(prefix))}`, async () => {
      const storage = bucketStorage(bucket, stepBucketPrefix(stepWord(prefix)));
      for await (const key of storage.list("")) {
        if (key.length > 0) break;
      }
      return undefined;
    });
  }
  const failed = problemsOf(findings);
  if (failed !== undefined) throw failed;
  return findings;
}
