import { agentId, type KeyPair, openSecret, SigningKey } from "@pitrus/core";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, auditLog, rescuedSigningKeys, sealedSigningKeys } from "../database/schema.js";
import { app, startServer, stopServer } from "../server.test-support.js";
import {
  type Admin,
  code,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  openSealed,
  rescueCopyFor,
  sealTo,
  unlock,
} from "./keys.test-support.js";

// The rescue copy of an agent's signing key (docs/adr/0057): what the master key of the rescue file gives back once
// every way in is lost. A false copy would be seen the day it serves only, so these tests open them for real.

let ada: Admin;
let accountKey: KeyPair;
let master: KeyPair;

beforeEach(async () => {
  await startServer();
  ada = await firstAdmin();
  accountKey = await createAccountKey(ada);
  master = await createMasterKey(ada, accountKey);
});
afterEach(stopServer);

const database = () => app.get<Database>(DATABASE);

/** An agent as 1.1.0 left it: its key sealed for the administrators given, without a rescue copy. */
async function olderAgent(id: string, holders: Record<string, KeyPair>, state: "installed" | "retired" = "installed") {
  const signingKey = SigningKey.generate();
  database()
    .insert(agents)
    .values({
      id,
      resourceName: id,
      serverRef: `ref-${id}`,
      serverName: `server of ${id}`,
      verifyingKey: signingKey.verifyingKey,
      image: "image",
      state,
      createdAt: "now",
      updatedAt: "now",
    })
    .run();
  for (const [accountId, key] of Object.entries(holders)) {
    const sealed = await sealTo(key.publicKey, signingKey.toText().reveal());
    database().insert(sealedSigningKeys).values({ agentId: id, accountId, sealed, createdAt: "now" }).run();
  }
  return signingKey;
}

async function missingFor(admin: Admin): Promise<unknown> {
  return ((await (await unlock(admin)).json()) as { withoutRescueCopy: unknown }).withoutRescueCopy;
}

const send = (admin: Admin, copies: Record<string, unknown>) =>
  admin.browser.post("/api/keys/rescue-copies", { copies });

function stored(agent: string): string | undefined {
  return database().select().from(rescuedSigningKeys).where(eq(rescuedSigningKeys.agentId, agent)).get()?.sealed;
}

describe("the rescue copies of the agents' signing keys", () => {
  it("are asked of the browser that opens the key of an older agent, and give the key back to the master key", async () => {
    const signingKey = await olderAgent("agent-old", { [ada.id]: accountKey });
    await olderAgent("agent-gone", { [ada.id]: accountKey }, "retired");
    expect(await missingFor(ada)).toEqual({
      masterPublicKey: master.publicKey,
      agents: { "agent-old": signingKey.verifyingKey },
    });
    const overview = async () =>
      ((await (await ada.browser.get("/api/keys")).json()) as { agentsWithoutRescueCopy: unknown })
        .agentsWithoutRescueCopy;
    expect(await overview()).toEqual([{ id: "agent-old", serverName: "server of agent-old" }]);

    const copy = await rescueCopyFor(ada, "agent-old", signingKey, master.publicKey);
    expect((await send(ada, { "agent-old": copy })).status).toBe(204);
    expect(await missingFor(ada)).toBeNull();
    expect(await overview()).toEqual([]);

    // Nothing but the master key of the file, and what the tool data holds.
    const { installationId } = (await (await ada.browser.get("/api/installation")).json()) as {
      installationId: string;
    };
    const label = { installationId, usage: "agent-signing-key" as const, agent: agentId("agent-old") };
    const back = SigningKey.parse(await openSecret(stored("agent-old") ?? "", master.privateKey, label));
    expect(back.verifyingKey).toBe(signingKey.verifyingKey);
    await expect(openSealed(stored("agent-old") ?? "", accountKey.privateKey)).rejects.toThrow();
    const actions = database().select({ action: auditLog.action, details: auditLog.details }).from(auditLog).all();
    expect(actions).toContainEqual({ action: "rescue_copies_added", details: { agents: 1 } });
  });

  it("are asked only of an administrator who holds the key", async () => {
    await olderAgent("agent-old", { [ada.id]: accountKey });
    const grace = await invitedAdmin(ada, "Grace");
    await createAccountKey(grace);
    expect(await missingFor(grace)).toBeNull();
  });

  it("are refused when the agent's own key did not sign them, and never replaced", async () => {
    const signingKey = await olderAgent("agent-old", { [ada.id]: accountKey });
    const other = await olderAgent("agent-other", { [ada.id]: accountKey });
    const good = await rescueCopyFor(ada, "agent-old", signingKey, master.publicKey);

    // A session alone holds no agent's key: another key, another agent's copy, or a copy changed after it was signed.
    const foreign = await rescueCopyFor(ada, "agent-old", SigningKey.generate(), master.publicKey);
    const moved = await rescueCopyFor(ada, "agent-other", other, master.publicKey);
    const changed = { ...good, sealed: foreign.sealed };
    for (const copy of [foreign, moved, changed]) {
      expect(await code(await send(ada, { "agent-old": copy }))).toBe("rescue_copy_refused");
    }
    expect(stored("agent-old")).toBeUndefined();
    expect(await code(await send(ada, { "agent-unknown": good }))).toBe("agent_not_found");

    expect((await send(ada, { "agent-old": good })).status).toBe(204);
    const later = await rescueCopyFor(ada, "agent-old", signingKey, master.publicKey);
    expect((await send(ada, { "agent-old": later })).status).toBe(204);
    expect(stored("agent-old")).toBe(good.sealed);
  });

  it("refuse one bad copy with all those sent beside it", async () => {
    const signingKey = await olderAgent("agent-old", { [ada.id]: accountKey });
    await olderAgent("agent-other", { [ada.id]: accountKey });
    const good = await rescueCopyFor(ada, "agent-old", signingKey, master.publicKey);
    expect(await code(await send(ada, { "agent-old": good, "agent-other": good }))).toBe("rescue_copy_refused");
    expect(stored("agent-old")).toBeUndefined();
  });
});
