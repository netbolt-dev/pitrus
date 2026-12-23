import { type BackupKind, type RestoreRequest, Secret, type StoredSegment } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { postgresLineage, postgresPosition } from "./positions.js";
import { activationNoteTasks, checkVersionTask, restorePlan, targetTexts } from "./tasks.js";

const LINEAGE = postgresLineage("7449133265405423652", 1);
const at = (lsn: bigint): ReturnType<typeof postgresPosition> => postgresPosition(LINEAGE, lsn);
const MB16 = 0x100_0000n;

function request(
  segments: StoredSegment[],
  backups: { file: string; kind: BackupKind }[] = [{ file: "backups/1.tar.gz", kind: "full" }],
): RestoreRequest {
  return {
    version: "17",
    writtenBy: ["17.2", "17.4"],
    leftOut: ["LD_PRELOAD"],
    target: new Date("2026-12-19T10:31:00.250Z"),
    database: { host: "restored", port: 5432, account: "app", password: Secret.of("main password") },
    dataPath: "/var/lib/postgresql/data",
    workPath: "/work",
    startup: { channel: "arguments", arguments: [] },
    backups: backups.map((backup) => ({ ...backup, start: at(2n * MB16 + 0x28n), end: at(2n * MB16 + 0x100n) })),
    segments,
  };
}

describe("the restore plan", () => {
  it("keeps the lists of a restore of 10,000 segments and 7 backups out of its variables, which stay under 32 KiB", () => {
    const segments = Array.from({ length: 10_000 }, (_, index) => ({
      file: `segment-${String(index)}`,
      start: at(BigInt(index + 2) * MB16),
      end: at(BigInt(index + 3) * MB16),
      complete: true,
    }));
    const backups = [
      { file: "backup-0", kind: "full" as const },
      ...Array.from({ length: 6 }, (_, index) => ({
        file: `backup-${String(index + 1)}`,
        kind: "incremental" as const,
      })),
    ];
    const plan = restorePlan(request(segments, backups), 17, 60);
    const tasks = [plan.imageCheck, ...plan.phases.flatMap((phase) => phase.tasks)];
    for (const task of tasks) {
      for (const variable of task.variables) {
        const value = variable.value instanceof Secret ? variable.value.reveal() : variable.value;
        expect(Buffer.byteLength(value), `${task.name}: ${variable.name}`).toBeLessThanOrEqual(32 * 1024);
      }
    }
    // The lists are files of the work volume, which the restore writes: the job's definition carries none.
    for (const task of tasks) expect(task.files ?? [], task.name).toEqual([]);
    const segmentsList = plan.workFiles?.find((file) => file.name === "restore-segments");
    expect(segmentsList?.content.split("\n")).toHaveLength(10_001);
  });

  it("checks the image first against the latest release that wrote the chains, on the database image", () => {
    const plan = restorePlan(
      request([{ file: "segments/1.gz", start: at(2n * MB16), end: at(3n * MB16), complete: true }]),
      17,
      60,
    );
    const check = plan.imageCheck;
    expect(check.image).toBe("database");
    expect(check.network).toBe(false);
    expect(check.dataVolumePath).toBeUndefined();
    expect(check.workPath).toBeUndefined();
    expect(Object.fromEntries(check.variables.map(({ name, value }) => [name, value]))).toEqual({
      PITRUS_FAMILY: "17",
      PITRUS_MINOR: "4",
      PITRUS_WRITTEN_BY: "17.4",
    });
  });

  it("names the variables left out to the reconstruction, for the summary, and refuses a name a script could misread", () => {
    const segment = { file: "segments/1.gz", start: at(2n * MB16), end: at(3n * MB16), complete: true };
    const reconstruct = restorePlan({ ...request([segment]), leftOut: ["LD_PRELOAD", "BASH_ENV"] }, 17, 60).phases[0]
      ?.tasks[0];
    expect(reconstruct?.variables.find((variable) => variable.name === "PITRUS_LEFT_OUT")?.value).toBe(
      "LD_PRELOAD,BASH_ENV",
    );
    expect(() => restorePlan({ ...request([segment]), leftOut: ["A',B"] }, 17, 60)).toThrow(/does not read/u);
  });

  it("writes the target as PostgreSQL reads it and as pg_waldump writes it, in UTC", () => {
    expect(targetTexts(new Date("2026-12-19T10:31:00.250Z"))).toEqual({
      setting: "2026-12-19 10:31:00.250000+00",
      waldump: "2026-12-19 10:31:00.250000",
    });
    expect(() => targetTexts(new Date(Number.NaN))).toThrow();
  });

  it("gives the reconstruction each segment's timeline and start, the last one partial", () => {
    const plan = restorePlan(
      request([
        { file: "segments/1.gz", start: at(2n * MB16), end: at(3n * MB16), complete: true },
        { file: "segments/2.gz", start: at(3n * MB16), end: at(3n * MB16 + 0x4000n), complete: false },
      ]),
      17,
      60,
    );
    const reconstruct = plan.phases[0]?.tasks[0];
    const file = (name: string) => {
      const path = reconstruct?.variables.find((variable) => variable.name === name)?.value;
      return plan.workFiles?.find((candidate) => path === `/work/${candidate.name}`)?.content;
    };
    expect(file("PITRUS_SEGMENTS_FILE")).toBe("segments/1.gz 1 0/02000000 1\nsegments/2.gz 1 0/03000000 0\n");
    expect(file("PITRUS_BACKUPS_FILE")).toBe("backups/1.tar.gz\n");
    expect(reconstruct?.dataVolumePath).toBe("/var/lib/postgresql/data");
    const finish = plan.phases[1]?.tasks[0];
    expect(finish?.variables.find((variable) => variable.name === "PGPASSWORD")?.value).toBeInstanceOf(Secret);
    expect(reconstruct?.variables.some((variable) => variable.name === "PITRUS_PGDATA")).toBe(false);
  });

  it("reconstructs into the data directory the copy's start-up moves into the volume", () => {
    const segment = { file: "segments/1.gz", start: at(2n * MB16), end: at(3n * MB16), complete: true };
    const plan = restorePlan(
      {
        ...request([segment]),
        startup: {
          channel: "arguments",
          arguments: [],
          environment: [
            { name: "TZ", value: Secret.of("UTC") },
            { name: "PGDATA", value: Secret.of("/var/lib/postgresql/data/first") },
            { name: "PGDATA", value: Secret.of("/var/lib/postgresql/data/pgdata") },
          ],
        },
      },
      17,
      60,
    );
    const reconstruct = plan.phases[0]?.tasks[0];
    expect(reconstruct?.variables.find((variable) => variable.name === "PITRUS_PGDATA")?.value).toBe(
      "/var/lib/postgresql/data/pgdata",
    );
  });

  it("refuses a partial segment before the last, a file name a script could misread, and lineages mixed", () => {
    const partial = { file: "segments/1.gz", start: at(2n * MB16), end: at(2n * MB16 + 0x10n), complete: false };
    const next = { file: "segments/2.gz", start: at(3n * MB16), end: at(4n * MB16), complete: true };
    expect(() => restorePlan(request([partial, next]), 17, 60)).toThrow(/partial/u);
    expect(() => restorePlan(request([{ ...next, file: "../x" }]), 17, 60)).toThrow();
    expect(() => restorePlan(request([{ ...next, file: "a b" }]), 17, 60)).toThrow();
    const other = postgresPosition(postgresLineage("7449133265405423652", 2), 3n * MB16);
    expect(() => restorePlan(request([{ ...next, start: other }]), 17, 60)).toThrow(/lineage/u);
  });

  it("combines incremental backups from PostgreSQL 17 on only", () => {
    const chain = [
      { file: "backups/1.tar.gz", kind: "full" as const },
      { file: "backups/2.tar.gz", kind: "incremental" as const },
    ];
    expect(() => restorePlan(request([], chain), 17, 60)).not.toThrow();
    expect(() => restorePlan(request([], chain), 16, 60)).toThrow();
    expect(() => restorePlan(request([], [...chain].reverse()), 17, 60)).toThrow();
  });
});

describe("the checks before activation", () => {
  const access = { host: "db", port: 5432, account: "main", password: Secret.of("main password") };
  const value = (task: { variables: readonly { name: string; value: unknown }[] }, name: string) =>
    task.variables.find((variable) => variable.name === name)?.value;

  it("compares the version the database reports with the family of the one chosen", () => {
    expect(value(checkVersionTask(access, "17.4"), "PITRUS_FAMILY")).toBe("17");
    expect(value(checkVersionTask(access, "18beta1"), "PITRUS_FAMILY")).toBe("18beta1");
    expect(() => checkVersionTask(access, "14")).toThrow(/does not support/u);
  });

  it("notes each setting that gives a secret through a command, in a task of its own", () => {
    const notes = activationNoteTasks(access);
    expect(notes.map(({ note }) => note)).toEqual([
      { code: "secret-command-in-file", setting: "ssl_passphrase_command" },
      { code: "secret-command-in-file", setting: "pgsodium.getkey_script" },
    ]);
    expect(new Set(notes.map(({ task }) => task.name)).size).toBe(2);
    for (const { task, note } of notes) {
      expect(value(task, "PITRUS_SETTING")).toBe(note.setting);
      expect(value(task, "PGPASSWORD")).toBeInstanceOf(Secret);
    }
  });
});
