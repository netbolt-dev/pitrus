// The words of the retention the screens share (docs/adr/0035): what a rule of the bucket breaks, and what the
// notices of the overview say.
import type { LifecycleProblem, Retention } from "../api.js";
import type { MessageKey } from "../i18n/messages.js";

const PLACES: Readonly<Record<string, MessageKey>> = {
  backup: "retention.placeBackup",
  basis: "retention.placeBasis",
  segment: "retention.placeSegment",
  "current-segment": "retention.placeCurrentSegment",
  state: "retention.placeState",
};

/** A sentence for a problem of the bucket's rules: its key and its values, the places given through `t`. */
export function problemText(
  problem: LifecycleProblem,
  t: (key: MessageKey) => string,
): { key: MessageKey; values: Record<string, string | number> } {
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
        values: { places: problem.places.map((place) => (PLACES[place] ? t(PLACES[place]) : place)).join(", ") },
      };
    case "too-short":
      return {
        key: "retention.problemTooShort",
        values: { rule: problem.rule, days: problem.days, needed: problem.needed },
      };
    case "versions-kept":
      return { key: "retention.problemVersionsKept", values: {} };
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
