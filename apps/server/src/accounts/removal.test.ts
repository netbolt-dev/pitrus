import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuditLogService } from "../audit/audit-log.service.js";
import { AccountsService } from "./accounts.service.js";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import {
  accountKeys,
  agents,
  invitations,
  passkeys,
  recoveryCodes,
  sealedSecrets,
  sealedSigningKeys,
  sessions,
} from "../database/schema.js";
import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  sealTo,
} from "../keys/keys.test-support.js";
import { app, auditRows, startServer, stopServer } from "../server.test-support.js";

// The departure of an administrator (architecture, section 6): another one removes their account, which takes their
// passkeys, sessions and sealed copies with it, and is told what the account could open.

beforeEach(startServer);
afterEach(stopServer);

function database(): Database {
  return app.get<Database>(DATABASE);
}

function rowsOf(accountId: string): Record<string, number> {
  const tables = { passkeys, recoveryCodes, sessions, accountKeys, sealedSecrets, sealedSigningKeys } as const;
  return Object.fromEntries(
    Object.entries(tables).map(([name, table]) => [
      name,
      database()
        .select()
        .from(table)
        .all()
        .filter((row) => row.accountId === accountId).length,
    ]),
  );
}

function addAgent(id: string, serverName: string, state: "installed" | "retired"): void {
  database()
    .insert(agents)
    .values({
      id,
      resourceName: `pitrus-agent-${id}`,
      serverRef: `server-${id}`,
      serverName,
      verifyingKey: "pitrus-sign-pub1test",
      image: "pitrus-agent:test",
      state,
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
    })
    .run();
}

describe("removing an administrator", () => {
  it("takes their passkeys, sessions and sealed copies, and says what they could open", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    const master = await createMasterKey(ada, adaKey);
    const grace = await invitedAdmin(ada, "Grace");
    const graceKey = await createAccountKey(grace);
    const share = {
      accountId: grace.id,
      publicKey: graceKey.publicKey,
      confirmKey: true,
      masterKey: await sealTo(graceKey.publicKey, master.privateKey.reveal()),
    };
    expect((await ada.browser.post("/api/keys/share", share, await confirmed(ada))).status).toBe(204);
    addAgent("agent-1", "edge", "installed");
    addAgent("agent-0", "old", "retired");
    for (const agentId of ["agent-1", "agent-0"]) {
      database()
        .insert(sealedSigningKeys)
        .values({ agentId, accountId: grace.id, sealed: "sealed", createdAt: "2026-12-20T10:00:00.000Z" })
        .run();
    }
    // An invitation Grace made and nobody used would let her back in.
    expect((await grace.browser.post("/api/invitations", {}, await confirmed(grace))).status).toBe(201);
    expect(rowsOf(grace.id)).toMatchObject({ passkeys: 1, sessions: 1, accountKeys: 1, sealedSecrets: 1 });

    const removed = await ada.browser.delete(`/api/accounts/${grace.id}`, await confirmed(ada), { name: "Grace" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({
      heldMasterKey: true,
      heldPlatformKey: false,
      agents: [{ id: "agent-1", serverName: "edge" }],
    });
    expect(rowsOf(grace.id)).toEqual({
      passkeys: 0,
      recoveryCodes: 0,
      sessions: 0,
      accountKeys: 0,
      sealedSecrets: 0,
      sealedSigningKeys: 0,
    });
    expect(
      database()
        .select()
        .from(invitations)
        .all()
        .filter((row) => row.usedAt === null),
    ).toEqual([]);
    expect(await grace.browser.signedIn()).toBe(false);
    expect(await ada.browser.signedIn()).toBe(true);
    expect(auditRows().find((row) => row.action === "account_removed")).toMatchObject({
      accountName: "Ada",
      details: { removedAccountId: grace.id, removedAccountName: "Grace" },
    });
    const names = ((await (await ada.browser.get("/api/accounts")).json()) as { accounts: { name: string }[] })
      .accounts;
    expect(names.map((account) => account.name)).toEqual(["Ada"]);
  });

  it("needs a fresh confirmation and the name typed again", async () => {
    const ada = await firstAdmin();
    const grace = await invitedAdmin(ada, "Grace");
    expect(await code(await ada.browser.delete(`/api/accounts/${grace.id}`, {}, { name: "Grace" }))).toBe(
      "confirmation_required",
    );
    for (const name of ["grace", "Ada", ""]) {
      const refused = await ada.browser.delete(`/api/accounts/${grace.id}`, await confirmed(ada), { name });
      expect(await code(refused)).toBe("name_mismatch");
    }
    expect(await grace.browser.signedIn()).toBe(true);
  });

  it("refuses one's own account, an unknown one, and so the last administrator", async () => {
    const ada = await firstAdmin();
    expect(await code(await ada.browser.delete(`/api/accounts/${ada.id}`, await confirmed(ada), { name: "Ada" }))).toBe(
      "own_account",
    );
    expect(
      await code(await ada.browser.delete("/api/accounts/no-such-account", await confirmed(ada), { name: "Nobody" })),
    ).toBe("account_not_found");
    expect(auditRows().filter((row) => row.action === "account_removed")).toEqual([]);
  });

  it("refuses to remove the last administrator, as when two remove each other at once", async () => {
    const ada = await firstAdmin();
    const grace = await invitedAdmin(ada, "Grace");
    const service = app.get(AccountsService);
    // Grace removes Ada; Ada's own removal of Grace, authenticated just before, comes second.
    service.removeAccount({ id: grace.id, name: "Grace" }, ada.id, "Ada", undefined);
    expect(() => service.removeAccount({ id: ada.id, name: "Ada" }, grace.id, "Grace", undefined)).toThrow(
      expect.objectContaining({ code: "last_administrator" }),
    );
    expect(await grace.browser.signedIn()).toBe(true);
  });

  it("is recorded in the audit log in the same transaction, or not at all", async () => {
    const ada = await firstAdmin();
    const grace = await invitedAdmin(ada, "Grace");
    const audit = app.get(AuditLogService);
    const failing = vi.spyOn(audit, "record").mockImplementation(() => {
      throw new Error("The audit log cannot be written.");
    });
    const refused = await ada.browser.delete(`/api/accounts/${grace.id}`, await confirmed(ada), { name: "Grace" });
    failing.mockRestore();
    expect(refused.status).toBe(500);
    expect(await grace.browser.signedIn()).toBe(true);
    expect(rowsOf(grace.id).sessions).toBeGreaterThan(0);
  });
});
