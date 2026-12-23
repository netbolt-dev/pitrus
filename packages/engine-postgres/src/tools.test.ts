import { describe, expect, it } from "vitest";

import { runToText, ToolError, type ToolRunner } from "./tools.js";

const PASSWORD = "a-password-of-the-database";

/** A tool that exits with an error, echoing the password it was run with. */
const echoing: ToolRunner = (_tool, _args, environment) => ({
  stdout: new Response("").body ?? new ReadableStream(),
  exit: Promise.resolve({ code: 2, stderr: `psql: error: password ${environment.PGPASSWORD ?? ""} refused` }),
  interrupt: () => undefined,
});

describe("the error of a tool", () => {
  it("masks the password of the environment the tool ran with, whatever the tool", async () => {
    const error = await runToText(echoing, "psql", ["-c", "SELECT 1"], { PGPASSWORD: PASSWORD }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ToolError);
    expect((error as ToolError).message).toBe("psql exited with code 2: psql: error: password ******** refused");
    expect((error as ToolError).stderr).not.toContain(PASSWORD);
    const receiver = new ToolError("pg_receivewal", 1, `could not connect with ${PASSWORD}`, { PGPASSWORD: PASSWORD });
    expect(receiver.message).not.toContain(PASSWORD);
  });
});
