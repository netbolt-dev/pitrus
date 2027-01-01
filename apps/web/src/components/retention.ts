// The words of the retention the screens share (docs/adr/0035): what a rule of the bucket breaks, and what the
// notices of the overview say.
import type { DatabaseFolder, ErasureMargins, Retention, RetentionProblem } from "../api.js";
import type { MessageKey } from "../i18n/messages.js";
import { tellApart } from "../place.js";

/** The texts, as the screens' `t` gives them. */
type Say = (key: MessageKey, values?: Record<string, string | number>) => string;

/** A number of days in words. */
export function daysText(days: number, t: Say): string {
  return days === 1 ? t("retention.dayOne") : t("retention.days", { days });
}

/**
 * The days after which what is deleted from a database has left its backups, for a kept duration: computed from the
 * margins the server reads in the rules it gives, never from a number of the screens (docs/adr/0063). Null when some
 * of it never goes.
 */
export function erasedAfter(keepDays: number, margins: ErasureMargins | null): number | null {
  return margins === null ? null : Math.max(keepDays + margins.extraDays, margins.atLeastDays);
}

/** That delay in a few words, beside a kept duration. */
export function erasedText(days: number | null, t: Say): string {
  return days === null ? t("retention.erasedNeverShort") : t("retention.erasedAfterShort", { days: daysText(days, t) });
}

/** How the screens name the database of a folder: told apart from another of the same name. */
export function folderNames(retention: Retention): (folder: DatabaseFolder) => string {
  const known = tellApart(
    retention.databases.map(({ database, name, place, host }) => ({
      id: database,
      name: name ?? database,
      place,
      host,
    })),
  );
  return ({ database }) => known.get(database)?.label ?? database;
}

const PLACES: Readonly<Record<string, MessageKey>> = {
  backup: "retention.placeBackup",
  basis: "retention.placeBasis",
  segment: "retention.placeSegment",
  "current-segment": "retention.placeCurrentSegment",
  state: "retention.placeState",
};

/** A sentence for a problem of the bucket's rules: its key and its values, the places given through `t`. */
export function problemText(
  problem: RetentionProblem,
  t: Say,
  nameOf: (folder: DatabaseFolder) => string,
): { key: MessageKey; values: Record<string, string | number> } {
  const words = (places: readonly string[]) =>
    places.map((place) => (PLACES[place] ? t(PLACES[place]) : place)).join(", ");
  switch (problem.kind) {
    case "takes-chains":
      return { key: "retention.problemTakesChains", values: { rule: problem.rule } };
    case "takes-documents":
      return { key: "retention.problemTakesDocuments", values: { rule: problem.rule } };
    case "unread":
      return { key: "retention.problemUnread", values: { rule: problem.rule } };
    case "kept-for-ever":
      return {
        key: "retention.problemKeptForEver",
        values: { places: words(problem.places) },
      };
    case "too-short": {
      const { rule, days, needed, folder } = problem;
      return folder === undefined
        ? { key: "retention.problemTooShort", values: { rule, days, needed } }
        : { key: "retention.problemTooShortOf", values: { rule, days, needed, database: nameOf(folder) } };
    }
    case "kept-too-long": {
      const values = { database: nameOf(problem.folder), places: words(problem.places), needed: problem.needed };
      return problem.days === undefined
        ? { key: "retention.problemKeptForEverOf", values }
        : { key: "retention.problemKeptTooLong", values: { ...values, days: problem.days } };
    }
    case "versions-kept":
      return problem.folder === undefined
        ? { key: "retention.problemVersionsKept", values: {} }
        : { key: "retention.problemVersionsKeptOf", values: { database: nameOf(problem.folder) } };
    case "kept-past":
      return {
        key: "retention.problemKeptPast",
        values: { database: nameOf(problem.folder), count: problem.objects },
      };
  }
}

const EXPOSURES: Readonly<Record<NonNullable<Retention["exposure"]>, MessageKey>> = {
  "pitrus-deletes": "retention.unprotectedPitrus",
  "key-erases": "retention.unprotectedErases",
  "key-unchecked": "retention.unprotectedUnchecked",
  overwrites: "retention.unprotectedOverwrites",
  "versioning-unread": "retention.unprotectedVersioningUnread",
};

/** Why the history is unprotected: Pitrus deletes, the key erases, no check concluded, or writes erase. */
export function unprotectedKey(retention: Retention): MessageKey {
  return EXPOSURES[retention.exposure ?? (retention.mode === "pitrus_deletes" ? "pitrus-deletes" : "key-unchecked")];
}
