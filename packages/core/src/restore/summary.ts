// The summary of a restore (architecture, section 3.3), read from what the last task of the restore prints
// (`Engine.restoreSummary`): the tables of the restored copy and their rows, what the restore keeps off for good, and
// what the copy was started without. The lines come from a job's logs, that is from the restored copy itself: they
// are read as data, never run, and a line that does not match is skipped.

/** A table of the restored copy, with its rows, or without them when counting it would run the copy's own code. */
export interface SummaryTable {
  readonly database: string;
  readonly schema: string;
  readonly table: string;
  readonly rows?: number;
}

/** What a restore summary says. */
export interface RestoreSummary {
  /** The tables listed, the largest first: the task lists a bounded number of them. */
  readonly tables: readonly SummaryTable[];
  /** The tables the task counted without listing them. */
  readonly moreTables: number;
  /**
   * Whether the start or the end of the task's output is missing from the lines read: the logs were cut, and what the
   * summary says may be wrong, or lack what the restore kept off and what the copy was started without.
   */
  readonly partial: boolean;
  /** The settings the restore keeps off for good, with the value the copy reads, until a switchover gives them back. */
  readonly keptOff: readonly { readonly setting: string; readonly value: string }[];
  /** The settings that give a secret by a command, disabled in the backup's files: set them in the start-up. */
  readonly secretCommands: readonly string[];
  /** The variables of the original's environment the copy was started without. */
  readonly leftOutVariables: readonly string[];
  /** The subscriptions of the copy, kept but stopped: the task lists a bounded number of them. */
  readonly subscriptions: readonly { readonly database: string; readonly subscription: string }[];
  /** The subscriptions the task counted without listing them. */
  readonly moreSubscriptions: number;
}

/** The lines the summary task prints, each a kind then fields apart by a tab. */
const KINDS = {
  start: "pitrus-summary-start",
  end: "pitrus-summary-end",
  moreTables: "pitrus-more-tables",
  moreSubscriptions: "pitrus-more-subscriptions",
  table: "pitrus-summary",
  keptOff: "pitrus-kept-off",
  secretCommand: "pitrus-secret-command",
  leftOut: "pitrus-left-out-variable",
  subscription: "pitrus-subscription",
} as const;

/** A name or value as the task writes it: a backslash, a tab, a line feed and a carriage return escaped. */
function unescape(text: string): string {
  return text.replace(/\\(.)/gu, (_match, character: string) => {
    switch (character) {
      case "t":
        return "\t";
      case "n":
        return "\n";
      case "r":
        return "\r";
      default:
        return character;
    }
  });
}

const ROWS = /^\d{1,15}$/u;
const COUNT = /^\d{1,9}$/u;

/**
 * Reads the summary of a restore from the lines of its summary task's logs, in order. Each line is a kind, then its
 * fields apart by tabs: `pitrus-summary-start` and `pitrus-summary-end`, which the task prints first and last;
 * `pitrus-summary`, database, schema, table and rows (empty when not counted); `pitrus-more-tables` and
 * `pitrus-more-subscriptions`, how many tables and subscriptions the task did not list;
 * `pitrus-kept-off`, setting, value and what it keeps off; `pitrus-secret-command`, setting and what to do;
 * `pitrus-left-out-variable`, name and what to do; `pitrus-subscription`, database, subscription and how to start it.
 * Names and values have a backslash, a tab, a line feed and a carriage return written `\\`, `\t`, `\n` and `\r`.
 * Other lines are skipped, and so is a line repeated: a log read again after a retry lists its lines once.
 */
export function readRestoreSummary(lines: readonly string[]): RestoreSummary {
  const tables: SummaryTable[] = [];
  const keptOff: { setting: string; value: string }[] = [];
  const secretCommands: string[] = [];
  const leftOutVariables: string[] = [];
  const subscriptions: { database: string; subscription: string }[] = [];
  let moreTables = 0;
  let moreSubscriptions = 0;
  let started = false;
  let ended = false;
  const seen = new Set<string>();
  for (const raw of lines) {
    // A log line may carry the platform's own prefix before the task's output: the kind starts the task's part.
    const line = raw.replace(/\r$/u, "");
    const start = Object.values(KINDS)
      .map((kind) => line.indexOf(`${kind}\t`))
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)[0];
    if (start === undefined) continue;
    const text = line.slice(start);
    if (seen.has(text)) continue;
    seen.add(text);
    const [kind, ...fields] = text.split("\t");
    const values = fields.map(unescape);
    switch (kind) {
      case KINDS.start:
        started = true;
        break;
      case KINDS.end:
        ended = true;
        break;
      case KINDS.moreTables: {
        const [count] = values;
        if (count !== undefined && COUNT.test(count)) moreTables = Number(count);
        break;
      }
      case KINDS.moreSubscriptions: {
        const [count] = values;
        if (count !== undefined && COUNT.test(count)) moreSubscriptions = Number(count);
        break;
      }
      case KINDS.table: {
        const [database, schema, table, rows] = values;
        if (database === undefined || schema === undefined || table === undefined || rows === undefined) break;
        if (rows !== "" && !ROWS.test(rows)) break;
        tables.push({ database, schema, table, ...(rows === "" ? {} : { rows: Number(rows) }) });
        break;
      }
      case KINDS.keptOff: {
        const [setting, value] = values;
        if (setting !== undefined && value !== undefined) keptOff.push({ setting, value });
        break;
      }
      case KINDS.secretCommand: {
        const [setting] = values;
        if (setting !== undefined && setting !== "") secretCommands.push(setting);
        break;
      }
      case KINDS.leftOut: {
        const [name] = values;
        if (name !== undefined && name !== "") leftOutVariables.push(name);
        break;
      }
      case KINDS.subscription: {
        const [database, subscription] = values;
        if (database !== undefined && subscription !== undefined) subscriptions.push({ database, subscription });
        break;
      }
      default:
        break;
    }
  }
  return {
    tables,
    moreTables,
    partial: !started || !ended,
    keptOff,
    secretCommands,
    leftOutVariables,
    subscriptions,
    moreSubscriptions,
  };
}
