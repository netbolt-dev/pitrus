// The end of a lineage uploads the last version of its current segment. With versions uploaded rarely, as in
// production (a minute apart), only that upload gives the closed chain the last change before the lineage ended.

import { expect, it } from "vitest";

import { eventually, Installation } from "./agent.test-support.js";

it("keeps in the closed chain the last change before the lineage ended", { timeout: 60_000 }, async () => {
  const test = await Installation.create({ endsLineageWith: "lineage-ended", changesPerSegment: 100 });
  try {
    test.start(undefined, { currentSegmentEvery: 600_000 });
    await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a backup");
    await test.write(7);
    const last = await test.write(1);
    test.database.branch("db-host-2");
    await test.write(2);
    await eventually(async () => (await test.chains())[0]?.closed === true, "the first chain closed", 20_000);
    const first = (await test.window()).ranges[0];
    expect(first?.end.getTime() ?? 0).toBeGreaterThanOrEqual(last.getTime() - 1);
  } finally {
    await test.dispose();
  }
});
