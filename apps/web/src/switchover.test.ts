import { describe, expect, it } from "vitest";

import type { CopyBackCheck, Warning } from "./api.js";
import { en } from "./i18n/en.js";
import { fr } from "./i18n/fr.js";
import type { MessageKey } from "./i18n/messages.js";
import { copyBackRefusals, shownWarnings, size, type WarningWords } from "./switchover.js";

// The warnings of a switchover (docs/adr/0037), in the words of each language: every kind has its text, with its
// numbers in units a person reads, and no value left unfilled.

function wordsOf(messages: object, locale: string): WarningWords {
  return {
    locale,
    t: (key: MessageKey, values: Record<string, string | number> = {}) => {
      const text = key
        .split(".")
        .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
      if (typeof text !== "string") throw new Error(`No text for ${key}.`);
      return text.replace(/\{(\w+)\}/gu, (whole, name: string) => String(values[name] ?? whole));
    },
  };
}

const LANGUAGES = [
  ["English", wordsOf(en, "en")],
  ["French", wordsOf(fr, "fr")],
] as const;
const [, english] = LANGUAGES[0];

/** One warning of each kind, as the server gives them. */
const EVERY_WARNING: Warning[] = [
  { kind: "later-writes-lost", target: "2026-12-20T09:41:00.000Z" },
  { kind: "writes-during-check-lost" },
  { kind: "copy-back-not-atomic" },
  {
    kind: "objects-removed",
    count: 3,
    shown: [
      { database: "app", kind: "table", name: "public.audit_2027" },
      { database: "app", kind: "index", name: "public.audit_2027_at" },
    ],
  },
  {
    kind: "clients-connected",
    sessions: [
      { account: "app", database: "app", client: "10.0.0.4", application: "api" },
      { account: "app", database: "app", client: "10.0.0.5", application: "" },
    ],
  },
  {
    kind: "copy-back-size",
    databases: [{ name: "app", restoredBytes: 3 * 1024 ** 3, originalBytes: 2 * 1024 ** 3 }],
    bytes: 3 * 1024 ** 3,
    logBoundBytes: 1024 ** 3,
  },
  { kind: "copy-back-by-database", databases: 2 },
  { kind: "databases-already-copied", databases: ["app"] },
  {
    kind: "protection-gap",
    databaseBytes: 1024 ** 3,
    logBoundBytes: 512 * 1024 ** 2,
    agentQueueBytes: 1024 ** 3,
    uploadBytesPerSecond: 10 * 1024 ** 2,
    fullBackupSeconds: 3_720,
  },
  { kind: "instance-kept" },
  { kind: "original-abandoned" },
  { kind: "working-database" },
  { kind: "settings-given-back" },
  {
    kind: "kept-off-for-good",
    secretCommands: ["ssl_passphrase_command"],
    leftOutVariables: ["LD_PRELOAD"],
    subscriptions: [{ database: "shop", subscription: "feed" }],
  },
  { kind: "first-backup-pending", fullBackupSeconds: 120 },
  { kind: "original-stopped" },
  { kind: "original-kept-running" },
];

describe("the warnings of a switchover", () => {
  for (const [language, words] of LANGUAGES) {
    it(`says each kind in ${language}, with every value filled`, () => {
      const shown = shownWarnings(EVERY_WARNING, "orders", words);
      expect(shown.map((warning) => warning.kind)).toEqual(EVERY_WARNING.map((warning) => warning.kind));
      for (const warning of shown) {
        expect(warning.text, warning.kind).not.toMatch(/\{\w+\}/u);
        for (const item of warning.items) expect(item, warning.kind).not.toMatch(/\{\w+\}/u);
      }
    });
  }

  it("names the original, and lists what a copy back removes, then how many more", () => {
    const [later, , , removed] = shownWarnings(EVERY_WARNING, "orders", english);
    expect(later?.text).toContain("orders");
    expect(removed?.items).toHaveLength(3);
    expect(removed?.items[0]).toContain("public.audit_2027");
    expect(removed?.items[2]).toContain("1");
  });

  for (const [language, words] of LANGUAGES) {
    it(`says one object removed in the singular in ${language}, never "1 objects"`, () => {
      const one: Warning = {
        kind: "objects-removed",
        count: 1,
        shown: [{ database: "app", kind: "table", name: "public.audit_2027" }],
      };
      const [removed] = shownWarnings([one], "orders", words);
      expect(removed?.text).toBe(words.t("switchover.warning.objectsRemovedOne"));
      expect(removed?.text).not.toMatch(/\b1\b/u);
    });
  }

  it("shows sizes in binary units, and the log a copy back writes beside what the original keeps", () => {
    expect(size(0, english)).toContain("0");
    expect(size(3 * 1024 ** 3, english)).toContain("3");
    const gap = shownWarnings(
      EVERY_WARNING.filter((warning) => warning.kind === "protection-gap"),
      "orders",
      english,
    )[0];
    // 1 GiB copied writes about 1.6 GiB of log; the original keeps 0.5 GiB, and the agent's outbox 1 GiB more.
    expect(gap?.text).toContain(size(1.6 * 1024 ** 3, english));
    expect(gap?.text).toContain(size(1.5 * 1024 ** 3, english));
    expect(gap?.items).toHaveLength(2);
  });

  it("says a working database's discard, and nothing kept off when the restore kept nothing off", () => {
    const [kept] = shownWarnings(
      [{ kind: "kept-off-for-good", secretCommands: [], leftOutVariables: [], subscriptions: [] }],
      "orders",
      english,
    );
    expect(kept?.text).toBe(en.switchover.warning.nothingKeptOff);
    expect(kept?.items).toEqual([]);
  });
});

describe("the refusals of a copy back", () => {
  const possible: CopyBackCheck = {
    databases: [{ name: "app", restoredBytes: 1000, originalBytes: 1200 }],
    alreadyCopied: [],
    missingRoles: [],
    onlyRestored: [],
    onlyOriginal: [],
    removed: [],
    removedCount: 0,
    sessions: [],
    space: { freeBytes: 1_000_000, neededBytes: 2_000 },
    locks: { needed: 10, available: 6_400 },
  };
  /** An add-on at another version than the original's image creates, in a database of both and in one of the copy's. */
  const VERSIONS = {
    name: "series",
    created: "2.32",
    update: "UPDATE series",
    databases: [
      { name: "app", restored: "2.17", original: "2.18" },
      { name: "system", restored: "2.17" },
    ],
  };

  for (const [language, words] of LANGUAGES) {
    it(`are none for a possible copy back, and say each reason in ${language}`, () => {
      expect(copyBackRefusals(possible, words)).toEqual([]);
      const refusals = copyBackRefusals(
        {
          ...possible,
          onlyRestored: ["staging"],
          missingRoles: ["reporting"],
          space: { freeBytes: 1_000, neededBytes: 2_000 },
          locks: { needed: 10_000, available: 6_400 },
          outdatedTool: { name: "dump-tool", release: "3.2", needed: "3.6" },
          addOnVersions: VERSIONS,
        },
        words,
      );
      expect(refusals).toHaveLength(6);
      const texts = refusals.map(({ text }) => text).join(" ");
      expect(texts).toContain("staging");
      expect(texts).toContain("reporting");
      for (const { text, items } of refusals) expect([text, ...items].join(" ")).not.toMatch(/\{\w+\}/u);
    });

    it(`say the tool too old and the release it takes, and the versions of an add-on, in ${language}`, () => {
      const [tool] = copyBackRefusals(
        { ...possible, outdatedTool: { name: "dump-tool", release: "3.2", needed: "3.6" } },
        words,
      );
      expect(tool?.text).toContain("dump-tool 3.2");
      expect(tool?.text).toContain("dump-tool 3.6");
      // The version the original's image creates and the statement that updates; then each database, on both sides.
      const [versions] = copyBackRefusals({ ...possible, addOnVersions: VERSIONS }, words);
      expect(versions?.text).toContain("series");
      expect(versions?.text).toContain("2.32");
      expect(versions?.text).toContain("UPDATE series");
      expect(versions?.items).toEqual([
        words.t("switchover.addOnBothSides", { database: "app", restored: "2.17", original: "2.18" }),
        words.t("switchover.addOnRestoredOnly", { database: "system", restored: "2.17" }),
      ]);
      // An image that does not have it at all: no version to name, and another remedy.
      const { created: _created, ...absent } = VERSIONS;
      const [missing] = copyBackRefusals({ ...possible, addOnVersions: absent }, words);
      expect(missing?.text).toBe(words.t("switchover.addOnMissing", { name: "series" }));
    });
  }

  it("leave out the versions of a database already copied back, which the copy back leaves as it is", () => {
    const [versions] = copyBackRefusals({ ...possible, alreadyCopied: ["app"], addOnVersions: VERSIONS }, english);
    expect(versions?.items).toHaveLength(1);
    expect(versions?.items[0]).toContain("system");
    expect(
      copyBackRefusals({ ...possible, alreadyCopied: ["app", "system"], addOnVersions: VERSIONS }, english),
    ).toEqual([]);
  });

  it("does not refuse for space the platform could not measure", () => {
    expect(copyBackRefusals({ ...possible, space: { neededBytes: 2_000 } }, english)).toEqual([]);
  });
});
