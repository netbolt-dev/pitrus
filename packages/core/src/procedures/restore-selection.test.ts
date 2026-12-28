import { describe, expect, it } from "vitest";

import { ChainBuilder, engine as chainEngine, minute } from "../backup/chains.test-support.js";
import { chainId } from "../repository/layout.js";
import { restoreSource } from "../restore/window.js";
import { handleKey, type PlatformStep } from "../seams/platform.js";
import { Secret } from "../seams/values.js";
import { FakeEngine } from "../testing/fake-engine.js";
import { FakePlatform } from "../testing/fake-platform.js";
import { procedureId } from "./plan.js";
import {
  IMAGE_CHECK_TASK,
  type RestoreInput,
  type RestoreInputs,
  restoredName,
  restoreCleanUpPlan,
  restoreOpenJob,
  restorePlan,
  restoreSelection,
  SUMMARY_TASK,
} from "./restore.js";

const KEY = Secret.of("platform-key");

function chains() {
  const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0);
  const b = new ChainBuilder("b", { previous: "a" }).backup(60, 65, 6, 7).log(60, 150, 6);
  return [a.build(), b.build()];
}

async function input(source: RestoreInput["source"]): Promise<RestoreInput> {
  const engine = new FakeEngine();
  const platform = new FakePlatform({ apiKey: KEY, engine });
  const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
  const details = await platform.open(KEY).readDatabase({ ref: original.ref });
  if (details === undefined) throw new Error("No original.");
  return {
    id: procedureId("pselection"),
    engine,
    version: "1",
    original: details,
    target: minute(6.5),
    source,
    chainKeys: [
      { chain: chainId("a"), key: Secret.of("chain-a") },
      { chain: chainId("b"), key: Secret.of("chain-b") },
    ],
    storage: [],
    agentImage: "agent:1",
  };
}

/** The jobs of a restore plan, written for a copy whose host is known, as plain data. */
function jobsOf(plan: ReturnType<typeof restorePlan>): unknown[] {
  const copy = { name: restoredName(procedureId("pselection")) };
  return plan.steps.flatMap((step) => {
    if (step.kind !== "platform" || !("build" in step.platform)) return [];
    const built: PlatformStep = step.platform.build({ [handleKey(copy)]: { host: "copy" } });
    const plain: unknown = JSON.parse(
      JSON.stringify(built, (_key, value: unknown) => (value instanceof Secret ? value.reveal() : value)),
    );
    return [plain];
  });
}

describe("the selection of a restore source", () => {
  it("plans, kept as JSON and read back, the same restore as the source it was taken from", async () => {
    const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
    if (source === undefined) throw new Error("No restore source.");
    const kept = JSON.parse(JSON.stringify(restoreSelection(source))) as ReturnType<typeof restoreSelection>;
    expect(kept.keys.map((key) => key.chain)).toEqual(source.keys.map((key) => key.chain));
    expect(kept.keys[0]?.sealedKey).toEqual(source.keys[0]?.sealedKey);
    // The public key the signed index names, against which a key opened for the restore is checked.
    expect(kept.keys.map((key) => key.publicKey)).toEqual(source.keys.map((key) => key.publicKey));
    expect(kept.keys[0]?.publicKey).toMatch(/^age1pq1/u);
    expect(jobsOf(restorePlan(await input(kept)))).toEqual(jobsOf(restorePlan(await input(source))));
  });

  it("carries a current segment uploaded in pieces into the restore's inputs, its objects end to end in one file", async () => {
    const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0);
    const b = new ChainBuilder("b", { previous: "a" })
      .backup(60, 65, 6, 7)
      .log(60, 150, 6)
      .segment(150, 157, 15, 18, { upload: 9, pieces: 2, changes: [15, 18] });
    const source = restoreSource([a.build(), b.build()], minute(17.5), { engine: chainEngine, now: minute(100) });
    if (source === undefined) throw new Error("No restore source.");
    const last = source.segments.at(-1);
    expect(last?.pieces).toHaveLength(2);
    const kept = JSON.parse(JSON.stringify(restoreSelection(source))) as ReturnType<typeof restoreSelection>;
    expect(kept.segments.at(-1)?.pieces?.map((object) => object.key)).toEqual(
      last?.pieces?.map((object) => object.key),
    );
    expect(jobsOf(restorePlan(await input(kept)))).toEqual(jobsOf(restorePlan(await input(source))));

    const written = restorePlan(await input(kept)).steps.find((step) => step.id === "write-inputs");
    if (written?.kind !== "storage" || written.operation.kind !== "put-object") throw new Error("No inputs written.");
    const inputs = JSON.parse(new TextDecoder().decode(written.operation.content)) as RestoreInputs;
    const file = `segment-${String(source.segments.length - 1)}`;
    expect(
      inputs.objects.filter((object) => object.file === file).map((object) => [object.key, object.append]),
    ).toEqual([
      [last?.pieces?.[0]?.key, undefined],
      [last?.pieces?.[1]?.key, true],
      [last?.object.key, true],
    ]);
    // The engine reads the file once, as a segment of its own.
    const list = inputs.files.find((item) => item.name === "restore-list")?.content.split("\n") ?? [];
    expect(list.filter((name) => name === file)).toHaveLength(1);
  });

  it("keeps no date, and nothing the plan does not read", () => {
    const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
    if (source === undefined) throw new Error("No restore source.");
    const selection = restoreSelection(source);
    expect(JSON.stringify(selection)).not.toMatch(/T\d\d:\d\d/u);
    expect(Object.keys(selection.chain)).toEqual(["chain", "engine"]);
    expect(Object.keys(selection.segments[0] ?? {}).sort()).toEqual(["complete", "end", "object", "start"]);
  });

  it("names the image check and the summary as the interface reads them, in jobs it can name", async () => {
    const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
    if (source === undefined) throw new Error("No restore source.");
    const jobs = jobsOf(restorePlan(await input(source))) as {
      job: { name: string; tasks: { name: string }[] };
    }[];
    expect(jobs[0]?.job.tasks[0]?.name).toBe(IMAGE_CHECK_TASK);
    const open = jobs.find((job) => job.job.name === restoreOpenJob(procedureId("pselection")));
    expect(open?.job.tasks.at(-1)?.name).toBe(SUMMARY_TASK);
  });

  it("cleans up by names alone, with the steps of the restore and none of the original's facts", async () => {
    const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
    if (source === undefined) throw new Error("No restore source.");
    const restore = await input(source);
    const plan = restorePlan(restore);
    for (const prepares of [true, false]) {
      const cleanUp = restoreCleanUpPlan({
        id: restore.id,
        prepares,
        original: restore.original.ref,
        server: restore.original.server,
      });
      expect(cleanUp.known).toEqual({});
      if (prepares) {
        expect(cleanUp.steps.map((step) => step.id)).toEqual(plan.steps.map((step) => step.id));
        expect(cleanUp.cleanUp).toEqual(plan.cleanUp);
      } else {
        expect(cleanUp.steps.map((step) => step.id)).toEqual([
          "write-inputs",
          "create",
          "start",
          "open",
          "remove-open",
          "remove-inputs",
        ]);
        expect(cleanUp.cleanUp.map((step) => step.id)).toEqual(["remove-open", "remove-inputs", "delete-copy"]);
      }
      // Its jobs are never built: a clean-up deletes them by their names.
      const open = cleanUp.steps.find((step) => step.id === "open");
      if (open?.kind !== "platform") throw new Error("No open step.");
      const deferred = open.platform;
      if (!("build" in deferred)) throw new Error("No deferred open step.");
      expect(() => deferred.build({})).toThrow(/builds none/u);
    }
  });
});
