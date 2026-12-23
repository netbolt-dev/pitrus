// The warnings of a switchover and of a discard, as the confirmation shows them before the person types the name
// (docs/adr/0037): each one in the words of the interface, with its numbers in the units and the time of this device.

import type { ConnectedSession, CopyBackCheck, Warning } from "./api.js";
import type { MessageKey } from "./i18n/messages.js";
import { formatDuration } from "./kit/time.js";

/** What the confirmation shows of a warning: a sentence, and the names it lists, if any. */
export interface ShownWarning {
  readonly kind: Warning["kind"];
  readonly text: string;
  readonly items: readonly string[];
}

/** What the warnings are put into words with: the texts of the interface, and the language of this device. */
export interface WarningWords {
  readonly t: (key: MessageKey, values?: Record<string, string | number>) => string;
  readonly locale: string;
}

const SIZE_UNITS = ["bytes", "kibibytes", "mebibytes", "gibibytes", "tebibytes"] as const;

/** A size in bytes, in the largest binary unit that keeps a number of one or more, as the monitoring shows them. */
export function size(bytes: number, words: WarningWords): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown = new Intl.NumberFormat(words.locale, { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(value);
  return words.t(`monitoring.sizes.${SIZE_UNITS[unit] ?? "bytes"}`, { size: shown });
}

/** A duration in seconds, as the interface shows one. */
function duration(seconds: number, words: WarningWords): string {
  return formatDuration(seconds * 1000, words.locale);
}

/** A minute in UTC, shown in the time of this device. */
function minute(iso: string, words: WarningWords): string {
  return new Intl.DateTimeFormat(words.locale, { dateStyle: "long", timeStyle: "short", hourCycle: "h23" }).format(
    new Date(iso),
  );
}

/** A client connected to the original, in a line: its account, its database, where from, and its application. */
export function shownSession(session: ConnectedSession, words: WarningWords): string {
  return words.t(session.application === "" ? "switchover.session" : "switchover.sessionNamed", {
    account: session.account,
    database: session.database,
    client: session.client,
    application: session.application,
  });
}

/** Each warning in the words of the interface, in the order the plan gives them. */
export function shownWarnings(warnings: readonly Warning[], name: string, words: WarningWords): ShownWarning[] {
  return warnings.map((warning) => shownWarning(warning, name, words));
}

function shownWarning(warning: Warning, name: string, words: WarningWords): ShownWarning {
  const { t } = words;
  const plain = (key: MessageKey, values?: Record<string, string | number>, items: readonly string[] = []) => ({
    kind: warning.kind,
    text: t(key, values),
    items,
  });
  switch (warning.kind) {
    case "later-writes-lost":
      return plain("switchover.warning.laterWritesLost", { name, target: minute(warning.target, words) });
    case "writes-during-check-lost":
      return plain("switchover.warning.writesDuringCheckLost");
    case "copy-back-not-atomic":
      return plain("switchover.warning.copyBackNotAtomic");
    case "objects-removed": {
      const items = warning.shown.map((object) =>
        t("switchover.removedObject", { database: object.database, kind: object.kind, name: object.name }),
      );
      const more = warning.count - warning.shown.length;
      return plain(
        warning.count === 1 ? "switchover.warning.objectsRemovedOne" : "switchover.warning.objectsRemoved",
        { count: warning.count },
        more > 0 ? [...items, t("switchover.more", { count: more })] : items,
      );
    }
    case "clients-connected":
      return plain(
        "switchover.warning.clientsConnected",
        { count: warning.sessions.length },
        warning.sessions.map((session) => shownSession(session, words)),
      );
    case "copy-back-size": {
      const items = warning.databases.map((database) =>
        t("switchover.copiedDatabase", {
          name: database.name,
          restored: size(database.restoredBytes, words),
          original: size(database.originalBytes, words),
        }),
      );
      return warning.logBoundBytes === undefined
        ? plain("switchover.warning.copyBackSize", { size: size(warning.bytes, words) }, items)
        : plain(
            "switchover.warning.copyBackSizeBounded",
            { size: size(warning.bytes, words), bound: size(warning.logBoundBytes, words) },
            items,
          );
    }
    case "copy-back-by-database":
      return plain("switchover.warning.copyBackByDatabase", { count: warning.databases });
    case "databases-already-copied":
      return plain("switchover.warning.databasesAlreadyCopied", {}, warning.databases);
    case "protection-gap": {
      const items = [
        ...(warning.uploadBytesPerSecond === undefined
          ? []
          : [t("switchover.uploadPace", { pace: size(warning.uploadBytesPerSecond, words) })]),
        ...(warning.fullBackupSeconds === undefined
          ? []
          : [t("switchover.gapDuration", { duration: duration(warning.fullBackupSeconds, words) })]),
      ];
      const bound = warning.logBoundBytes + (warning.agentQueueBytes ?? 0);
      return plain(
        "switchover.warning.protectionGap",
        { log: size(warning.databaseBytes * COPY_BACK_LOG_PER_BYTE, words), bound: size(bound, words) },
        items,
      );
    }
    case "instance-kept":
      return plain("switchover.warning.instanceKept", { name });
    case "original-abandoned":
      return plain("switchover.warning.originalAbandoned", { name });
    case "working-database":
      return plain("switchover.warning.workingDatabase");
    case "settings-given-back":
      return plain("switchover.warning.settingsGivenBack", { name });
    case "kept-off-for-good": {
      const items = [
        ...warning.secretCommands.map((setting) => t("switchover.keptOffCommand", { setting })),
        ...warning.leftOutVariables.map((variable) => t("switchover.keptOffVariable", { name: variable })),
        ...warning.subscriptions.map((item) =>
          t("switchover.keptOffSubscription", { subscription: item.subscription, database: item.database }),
        ),
      ];
      return items.length === 0
        ? plain("switchover.warning.nothingKeptOff")
        : plain("switchover.warning.keptOffForGood", {}, items);
    }
    case "first-backup-pending":
      return warning.fullBackupSeconds === undefined
        ? plain("switchover.warning.firstBackupPending")
        : plain("switchover.warning.firstBackupPendingFor", {
            duration: duration(warning.fullBackupSeconds, words),
          });
    case "original-stopped":
      return plain("switchover.warning.originalStopped", { name });
    case "original-kept-running":
      return plain("switchover.warning.originalKeptRunning", { name });
  }
}

/**
 * How much log a copy back writes per byte it loads, as the core counts it (packages/core, `COPY_BACK_LOG_PER_BYTE`,
 * ADR 0029): the warning of a gap in protection shows the log it expects.
 */
export const COPY_BACK_LOG_PER_BYTE = 1.6;

/** Why a check found a copy back impossible, with its remedy, and the databases it names, if any. */
export interface ShownRefusal {
  readonly text: string;
  readonly items: readonly string[];
}

/** Why a check found a copy back impossible, in the words of the interface: none when it is possible. */
export function copyBackRefusals(check: CopyBackCheck, words: WarningWords): ShownRefusal[] {
  const { t } = words;
  const refusals: ShownRefusal[] = [];
  const refuse = (text: string, items: readonly string[] = []): void => {
    refusals.push({ text, items });
  };
  if (check.onlyRestored.length > 0 || check.onlyOriginal.length > 0) {
    refuse(
      t("switchover.databasesDiffer", {
        restored: check.onlyRestored.join(", ") || "-",
        original: check.onlyOriginal.join(", ") || "-",
      }),
    );
  }
  if (check.space.freeBytes !== undefined && check.space.freeBytes < check.space.neededBytes) {
    refuse(
      t("switchover.notEnoughSpace", {
        free: size(check.space.freeBytes, words),
        needed: size(check.space.neededBytes, words),
      }),
    );
  }
  if (check.locks.needed > check.locks.available) {
    refuse(t("switchover.lockTableTooSmall", { needed: check.locks.needed, available: check.locks.available }));
  }
  if (check.missingRoles.length > 0) {
    refuse(t("switchover.rolesMissing", { roles: check.missingRoles.join(", ") }));
  }
  if (check.outdatedTool !== undefined) {
    refuse(t("switchover.toolOutdated", check.outdatedTool));
  }
  const addOn = check.addOnVersions;
  // A database already copied back is left as it is: its versions do not matter, unless the person copies it again,
  // which the server then refuses.
  const differing = addOn?.databases.filter((database) => !check.alreadyCopied.includes(database.name)) ?? [];
  if (addOn !== undefined && differing.length > 0) {
    refuse(
      addOn.created === undefined
        ? t("switchover.addOnMissing", { name: addOn.name })
        : t("switchover.addOnVersionsDiffer", { name: addOn.name, created: addOn.created, update: addOn.update }),
      differing.map(({ name, restored, original }) =>
        original === undefined
          ? t("switchover.addOnRestoredOnly", { database: name, restored })
          : t("switchover.addOnBothSides", { database: name, restored, original }),
      ),
    );
  }
  return refusals;
}
