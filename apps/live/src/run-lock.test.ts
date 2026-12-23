import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { holdInterfaceTrial, holdRun, imagesInUse, noteRunImage } from "./run-lock.js";

const folders: string[] = [];

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "pitrus-runs-"));
  folders.push(made);
  return made;
}

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

/** A living process other than this one: the parent of the test's process. */
const otherLiving = (): number => process.ppid;

/** The identifier of a process that has exited. */
function deadProcess(): number {
  const child = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  return Number(child.stdout);
}

describe("the lock of a run", () => {
  it("is held, then let go", () => {
    const where = folder();
    const release = holdRun("s27a", where);
    expect(readdirSync(where)).toEqual(["s27a.run"]);
    release();
    expect(readdirSync(where)).toEqual([]);
  });

  it("refuses a second run of the same prefix, and the step's own run beside one of its lanes", () => {
    const where = folder();
    writeFileSync(join(where, "s27a.run"), String(otherLiving()));
    expect(() => holdRun("s27a", where)).toThrow(`s27a (process ${String(otherLiving())})`);
    expect(() => holdRun("s27", where)).toThrow("Another run is going");
    const lane = holdRun("s27b", where);
    const other = holdRun("s12", where);
    lane();
    other();
    expect(readdirSync(where)).toEqual(["s27a.run"]);
  });

  it("takes over a run whose process is gone", () => {
    const where = folder();
    writeFileSync(join(where, "s27.run"), String(deadProcess()));
    const release = holdRun("s27", where);
    release();
    expect(readdirSync(where)).toEqual([]);
  });

  it("notes the commits of a run's images, which count while its process lives", () => {
    const where = folder();
    const first = "0123456789abcdef0123456789abcdef01234567";
    const second = "89abcdef0123456789abcdef0123456789abcdef";
    const release = holdRun("s27a", where);
    noteRunImage(first, "s27a", where);
    noteRunImage(second, "s27b", where);
    writeFileSync(join(where, "s27c.run"), `${String(deadProcess())}\nimage ${second}`);
    expect([...imagesInUse(where)]).toEqual([first]);
    release();
    expect([...imagesInUse(where)]).toEqual([]);
    // A run of another process that noted an image still holds its word.
    writeFileSync(join(where, "s27d.run"), `${String(otherLiving())}\nimage ${second}`);
    expect(() => holdRun("s27d", where)).toThrow(`s27d (process ${String(otherLiving())})`);
    expect([...imagesInUse(where)]).toEqual([second]);
  });
});

describe("the lock of the trials of the interface", () => {
  /** Holds the lock as a trial of another living process does: taken, then handed to that process. */
  function heldElsewhere(where: string): void {
    holdInterfaceTrial(where);
    const [file] = readdirSync(where);
    if (file === undefined) throw new Error("No lock written.");
    writeFileSync(join(where, file), String(otherLiving()));
  }

  it("refuses an s17 while an s16 goes, and an s16 while an s17 goes", () => {
    const where = folder();
    heldElsewhere(where);
    expect(() => holdInterfaceTrial(where)).toThrow(`process ${String(otherLiving())}`);
  });

  it("refuses a second lane of s16 beside the first", () => {
    const where = folder();
    // Both lanes, s16a and s16b, take the same lock, whatever their prefix.
    heldElsewhere(where);
    expect(() => holdInterfaceTrial(where)).toThrow("Another run is going");
  });

  it("is held, then let go, and leaves the runs of the steps alone", () => {
    const where = folder();
    const release = holdInterfaceTrial(where);
    const step = holdRun("s16", where);
    step();
    release();
    expect(readdirSync(where)).toEqual([]);
  });
});

describe("the trials of the interface", () => {
  it.each(["s16", "s17"])("%s takes their lock before it starts anything, and lets it go at its end", (trial) => {
    const source = readFileSync(new URL(`../live/${trial}.live.ts`, import.meta.url), "utf8");
    const setup = /\nbeforeAll\(async \(\) => \{\n([\s\S]*?)\n\}\);/u.exec(source)?.[1] ?? "";
    // The first gesture of the setup, before any access to the test Dokploy.
    expect(
      setup
        .split("\n")
        .find((line) => !line.trim().startsWith("//"))
        ?.trim(),
    ).toBe("releaseTrial = holdInterfaceTrial();");
    expect(source).toMatch(/\nafterAll\(\(\) => \{\n {2}releaseTrial\?\.\(\);\n\}\);/u);
  });
});
