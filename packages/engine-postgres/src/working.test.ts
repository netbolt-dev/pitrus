import { Secret, UnreadableWorkingSettingsError } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { WORKING_SETTINGS } from "./scripts.js";
import { GIVEN_BACK } from "./startup.js";
import { readWorkingSettings, workingSettingsTask } from "./working.js";

const COPY = { host: "copy", port: 5432, account: "postgres", password: Secret.of("secret-copy-password") };
const ORIGINAL = { host: "original", port: 5433, account: "postgres", password: Secret.of("secret-main-password") };

describe("workingSettingsTask", () => {
  it("reaches the copy through libpq's variables and the original through its own, the passwords as secrets", () => {
    const task = workingSettingsTask(COPY, ORIGINAL);
    expect(task).toMatchObject({ name: "working-settings", image: "agent", network: true, after: [] });
    expect(task.script).toBe(WORKING_SETTINGS);
    const variables = Object.fromEntries(task.variables.map((v) => [v.name, v.value]));
    expect(variables).toMatchObject({
      PGHOST: "copy",
      PGPORT: "5432",
      PITRUS_ORIGINAL_HOST: "original",
      PITRUS_ORIGINAL_PORT: "5433",
    });
    expect(variables.PGPASSWORD).toBeInstanceOf(Secret);
    expect(variables.PITRUS_ORIGINAL_PASSWORD).toBeInstanceOf(Secret);
    expect(task.script).not.toMatch(/secret-(copy|main)-password/u);
  });

  it("gives back each setting of the list, and never prints a value", () => {
    for (const name of GIVEN_BACK) expect(WORKING_SETTINGS).toContain(`'${name}'`);
    expect(WORKING_SETTINGS).not.toMatch(/echo "\$statements"|set -x/u);
  });
});

describe("readWorkingSettings", () => {
  it("reads a complete report among the job's other lines", () => {
    expect(
      readWorkingSettings([
        "The database at copy answers.",
        "pitrus-subscription-disabled\torders\tfeed\\tA",
        "pitrus-given-back\tarchive_mode",
        "pitrus-given-back\tshared_preload_libraries",
        "pitrus-kept-off\tsynchronous_standby_names\twaits-for-standbys",
        "pitrus-kept-off\tssl_passphrase_command\tgives-secret-by-command",
        "pitrus-working-done",
      ]),
    ).toEqual({
      givenBack: ["archive_mode", "shared_preload_libraries"],
      keptOff: [
        { setting: "synchronous_standby_names", reason: "waits-for-standbys" },
        { setting: "ssl_passphrase_command", reason: "gives-secret-by-command" },
      ],
      subscriptionsDisabled: [{ database: "orders", subscription: "feed\tA" }],
      refused: [],
    });
  });

  it("reads a refusal, which ends the output", () => {
    expect(
      readWorkingSettings([
        "pitrus-refused\tsettings-locked\t",
        "pitrus-refused\tlibrary-missing\tpg_cron",
        "pitrus-refused\tlibrary-by-path\t/opt/x",
      ]).refused,
    ).toEqual([
      { code: "settings-locked" },
      { code: "library-missing", name: "pg_cron" },
      { code: "library-by-path", name: "/opt/x" },
    ]);
  });

  it("refuses an output that stopped before its end, or a line of its own it does not write", () => {
    for (const output of [
      [],
      ["pitrus-given-back\tarchive_mode"],
      ["pitrus-kept-off\tssl_sni\tbecause", "pitrus-working-done"],
      ["pitrus-refused\tunknown\t"],
      ["pitrus-given-back\tarchive_mode\textra", "pitrus-working-done"],
    ]) {
      expect(() => readWorkingSettings(output)).toThrow(UnreadableWorkingSettingsError);
    }
  });
});
