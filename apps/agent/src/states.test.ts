// The keys of the agent's states (docs/adr/0061): a new key every sixty states, so that a bucket that keeps versions
// never holds more than sixty of one; the keys superseded deleted when the agent may; the key of the first layout read
// at the start and never written again; and the provider's message kept in the log when the storage refuses a state.

import { afterEach, expect, it, onTestFailed } from "vitest";

import {
  AccessDeniedError,
  firstLayoutStateKey,
  stateKey,
  STATES_PER_KEY,
  statesPrefix,
  writeAgentState,
} from "@pitrus/core";

import { eventually, Installation, S3_ACCESS_KEY, S3_SECRET_KEY } from "./agent.test-support.js";

let installation: Installation | undefined;

afterEach(async () => {
  await installation?.dispose();
  installation = undefined;
});

async function setUp(): Promise<Installation> {
  const created = await Installation.create();
  installation = created;
  onTestFailed(() => {
    console.log(created.lines.join("\n"));
  });
  return created;
}

/** The keys of the agent's states in the bucket, of both layouts. */
async function stateKeys(test: Installation): Promise<string[]> {
  const keys: string[] = [];
  for await (const key of test.storage.list(firstLayoutStateKey(test.agent))) keys.push(key);
  return keys;
}

/** Runs the agent, its state written every 2 ms, until it has written that many states. */
async function runUntil(test: Installation, states: number, environment: Record<string, string> = {}): Promise<void> {
  test.start(test.settings({}, environment), { stateEvery: 2 });
  await eventually(async () => ((await test.state())?.sequence ?? -1) >= states, `${String(states)} states`, 20_000);
  await test.stop();
}

it("writes its states under a new key every sixty, and deletes the keys superseded when it may", async () => {
  const test = await setUp();
  await runUntil(test, 3 * STATES_PER_KEY);

  const newest = await test.state();
  const sequence = newest?.sequence ?? -1;
  const written = [...test.storage.writes].filter(([key]) => key.startsWith(statesPrefix(test.agent)));
  // At least four keys written, each at most sixty times: the versions of one key in a bucket that keeps them.
  expect(written.length).toBeGreaterThanOrEqual(4);
  expect(Math.max(...written.map(([, writes]) => writes))).toBeLessThanOrEqual(STATES_PER_KEY);
  expect(test.storage.writes.get(firstLayoutStateKey(test.agent))).toBeUndefined();
  // Only the current key and the one before it stay.
  const kept = await stateKeys(test);
  expect(kept.at(-1)).toBe(stateKey(test.agent, sequence));
  expect(kept).toHaveLength(2);
  expect(test.lines.some((line) => line.includes("Deleted states superseded"))).toBe(true);
  // Tagged with their place, for the rule of the states.
  expect(test.storage.tags.get(stateKey(test.agent, sequence))).toEqual({ "pitrus-place": "state" });
});

it("leaves the keys superseded to the bucket's rules when it does not delete", async () => {
  const test = await setUp();
  await runUntil(test, 3 * STATES_PER_KEY, { PITRUS_S3_DELETE_STALE_UPLOADS: "false" });
  expect((await stateKeys(test)).length).toBeGreaterThanOrEqual(4);
  expect(test.lines.some((line) => line.includes("Deleted states superseded"))).toBe(false);
});

it("stops deleting once its key is refused, and goes on writing its states", async () => {
  const test = await setUp();
  test.storage.refusedDeletes = () => new AccessDeniedError("The storage refused the deletion: HTTP 403 AccessDenied.");
  await runUntil(test, 4 * STATES_PER_KEY);
  // One refusal, then no more attempts: the keys stay.
  expect(test.storage.deletions.filter((key) => key.includes("/state"))).toHaveLength(1);
  expect((await stateKeys(test)).length).toBeGreaterThanOrEqual(4);
  expect(test.lines.filter((line) => line.includes("cannot delete: the states superseded"))).toHaveLength(1);
});

it("continues the numbers of an agent of an earlier version, from the key of the first layout, never written again", async () => {
  const test = await setUp();
  const former = { agent: test.agent, sequence: 4_999, written: new Date(), databases: [] };
  await test.storage.put(firstLayoutStateKey(test.agent), writeAgentState(former, test.signingKey));

  await runUntil(test, 5_000);

  const keys = await stateKeys(test);
  expect(keys).not.toContain(firstLayoutStateKey(test.agent));
  expect(keys.at(-1)).toBe(stateKey(test.agent, (await test.state())?.sequence ?? -1));
  expect(test.storage.writes.get(stateKey(test.agent, 5_000))).toBeGreaterThan(0);
  expect(test.storage.writes.get(firstLayoutStateKey(test.agent))).toBe(1);
});

it("keeps the first layout's state while it may not delete, and is read past it", async () => {
  const test = await setUp();
  const former = { agent: test.agent, sequence: 70, written: new Date(), databases: [] };
  await test.storage.put(firstLayoutStateKey(test.agent), writeAgentState(former, test.signingKey));

  await runUntil(test, 72, { PITRUS_S3_DELETE_STALE_UPLOADS: "false" });

  expect(await stateKeys(test)).toContain(firstLayoutStateKey(test.agent));
  expect((await test.state())?.sequence).toBeGreaterThanOrEqual(72);
});

it("keeps in its log what the provider said when the storage refuses its state, and nothing secret", async () => {
  const test = await setUp();
  test.storage.failingKeys = /\/states\//u;
  test.storage.failure = () =>
    Object.assign(new Error("The storage refused the writing of agent-1/states/0000000000: HTTP 400 BadRequest."), {
      providerMessage: "Too many versions for this object.",
    });
  test.start(test.settings(), { stateEvery: 2 });
  const line = await eventually(
    () => test.lines.find((candidate) => candidate.includes("The state could not be written")),
    "a state refused",
  );
  await test.stop();
  expect(JSON.parse(line)).toMatchObject({
    level: "warn",
    key: "agent-1/states/0000000000",
    error:
      'The storage refused the writing of agent-1/states/0000000000: HTTP 400 BadRequest. The provider says: "Too many versions for this object."',
  });
  expect(test.lines.filter((one) => one.includes(S3_ACCESS_KEY) || one.includes(S3_SECRET_KEY))).toEqual([]);
});
