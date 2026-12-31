// The failure alerts of Pitrus (architecture, section 3.6; docs/adr/0023-monitoring.md): their kinds, the neutral
// sentence of each, and the request that posts one to an alert channel. Failures only, never a message of success
// nor one that a failure is over. The agent alerts on what it sees of its databases and of the storage; the interface
// on what it reads of the repository and of the platform. An alert names the agent, the database and the kind of
// failure; it never carries an error's message, which could quote an address, a key or a tool's output.

import type { AgentId, DatabaseId } from "../repository/layout.js";

/** The kinds of failure the agent alerts on. */
export const AGENT_ALERT_KINDS = [
  /** The database does not answer. */
  "database-unreachable",
  /** The capture of the log fails again and again. */
  "capture-failing",
  /** The log has a gap: a restore cannot reach every moment until the next full backup. */
  "log-gap",
  /** The database dropped log it held for the agent, past its limit: the chain is broken. */
  "log-lost",
  /**
   * The database holds more log for the agent than the warning level, a fixed 1 GiB whatever its own limit
   * (`RETAINED_LOG_WARNING_BYTES`, docs/adr/0023): one whose limit is lower drops its log first, and alerts `log-lost`.
   */
  "log-retained",
  /** A backup fails again and again. */
  "backup-failing",
  /** No full backup ended for longer than the schedule allows, failing or not. */
  "backup-overdue",
  /** Uploads to the storage fail again and again. */
  "upload-failing",
  /** The oldest log not yet listed waits for longer than allowed: the restore window falls behind the database. */
  "upload-lag",
  /** The agent cannot release what an abandoned database holds for it. */
  "release-failing",
] as const;

/** The kinds of failure the interface alerts on. */
export const INTERFACE_ALERT_KINDS = [
  /** The agent's state has not changed for longer than allowed: the agent, its server or its storage is down. */
  "agent-silent",
  /** The verification of the repository found something refused, missing or rolled back. */
  "repository-damaged",
  /** The way the platform starts the database, or where it runs it, would make a restore refuse. */
  "restore-refused",
  /** The backups of the tool data keep failing (docs/adr/0032). */
  "tool-backup-failing",
  /** The storage does not keep a database's backups for the duration set for it, longer or shorter (docs/adr/0063). */
  "retention-mismatch",
] as const;

export type AgentAlertKind = (typeof AGENT_ALERT_KINDS)[number];
export type InterfaceAlertKind = (typeof INTERFACE_ALERT_KINDS)[number];
export type AlertKind = AgentAlertKind | InterfaceAlertKind;

const DESCRIPTIONS: Readonly<Record<AlertKind, string>> = {
  "database-unreachable": "The database does not answer.",
  "capture-failing": "The capture of the database's log keeps failing.",
  "log-gap": "The database's log has a gap: a restore cannot reach every moment until the next full backup.",
  "log-lost": "The database dropped log it held for the agent: the chain is broken until the next full backup.",
  "log-retained": "The database holds a large amount of log for the agent, close to its limit.",
  "backup-failing": "A backup of the database keeps failing.",
  "backup-overdue": "No full backup of the database ended for longer than its schedule allows.",
  "upload-failing": "Uploads to the storage keep failing: the backups fall behind.",
  "upload-lag": "The database's log waits too long to be uploaded: the restore window falls behind.",
  "release-failing": "The agent cannot release what the abandoned database holds for it.",
  "agent-silent": "The agent has not written its state for too long: it, its server or the storage may be down.",
  "repository-damaged": "The verification of the backups found objects refused, missing or rolled back.",
  "restore-refused": "The way the platform starts or runs the database would make a restore of it refuse.",
  "tool-backup-failing":
    "The backups of the interface's own data keep failing: it could not be set up again from them.",
  "retention-mismatch":
    "The storage does not keep the database's backups for the duration set for it: its rules, or a deletion, need attention.",
};

/** The neutral sentence of a kind of failure. */
export function alertDescription(kind: AlertKind): string {
  return DESCRIPTIONS[kind];
}

/** An alert: what failed, and where. */
export interface Alert {
  readonly kind: AlertKind;
  readonly agent?: AgentId;
  readonly database?: DatabaseId;
  /** The database's name as the person knows it, when known. */
  readonly databaseName?: string;
  /** Where the platform shows the database, from the widest group to the narrowest, when known. */
  readonly databasePlace?: readonly string[];
  /** When the failure became an alert. */
  readonly time: Date;
}

/** The shapes an alert channel takes (docs/adr/0012). */
export const ALERT_FORMATS = ["discord", "slack", "json"] as const;
export type AlertFormat = (typeof ALERT_FORMATS)[number];

/** The document of an alert posted as plain JSON. */
export interface AlertDocument {
  readonly kind: AlertKind;
  readonly agent?: string;
  readonly database?: string;
  readonly databaseName?: string;
  readonly databasePlace?: readonly string[];
  readonly message: string;
  readonly time: string;
}

/** What posts an alert: a JSON body. */
export interface AlertRequest {
  readonly contentType: "application/json";
  readonly body: string;
}

/** The JSON document of an alert. */
export function alertDocument(alert: Alert): AlertDocument {
  return {
    kind: alert.kind,
    ...(alert.agent === undefined ? {} : { agent: alert.agent }),
    ...(alert.database === undefined ? {} : { database: alert.database }),
    ...(alert.databaseName === undefined ? {} : { databaseName: alert.databaseName }),
    ...(alert.databasePlace === undefined ? {} : { databasePlace: alert.databasePlace }),
    message: alertDescription(alert.kind),
    time: alert.time.toISOString(),
  };
}

// A name the person chose may hold any character: in a chat message, only letters, digits and a few signs are kept,
// so that it can neither mention anyone, format the message, nor become a link.
function plain(text: string): string {
  return text.replace(/[^\p{L}\p{N} ._()-]/gu, "?").slice(0, 100);
}

/** What fails when an alert names neither an agent nor a database. */
function nowhere(kind: AlertKind): string {
  return kind === "tool-backup-failing" ? "the interface" : "the repository";
}

/**
 * The text of an alert in a chat message: the sentence, then what fails, a database of an agent, with where the
 * platform shows it when that is known, since two databases may have the same name; or the agent itself
 * when the failure is its own (its state that cannot be written), the interface for its own backups, or the
 * repository when neither is known.
 */
function chatText(alert: Alert): string {
  const database =
    alert.database === undefined
      ? undefined
      : alert.databaseName === undefined
        ? `database ${alert.database}`
        : `database ${plain(alert.databaseName)} (${alert.database})`;
  const place = (alert.databasePlace ?? []).map(plain).join(" / ");
  const placed = database === undefined || place === "" ? database : `${database}, in ${place}`;
  const agent = alert.agent === undefined ? undefined : `agent ${alert.agent}`;
  const where =
    placed !== undefined && agent !== undefined
      ? `${placed}, of ${agent}`
      : (placed ?? (agent === undefined ? nowhere(alert.kind) : `${agent} itself`));
  return [`Pitrus: ${alertDescription(alert.kind)}`, `On ${where}.`, `${alert.kind}, ${alert.time.toISOString()}`].join(
    "\n",
  );
}

function channelRequest(format: AlertFormat, text: string, document: unknown): AlertRequest {
  const body =
    format === "discord"
      ? { content: text, allowed_mentions: { parse: [] } }
      : format === "slack"
        ? { text }
        : document;
  return { contentType: "application/json", body: JSON.stringify(body) };
}

/**
 * The request that posts an alert to a channel: a Discord or Slack incoming webhook, which shows a text and mentions
 * no one, or the plain JSON document.
 */
export function alertRequest(alert: Alert, format: AlertFormat): AlertRequest {
  return channelRequest(format, chatText(alert), alertDocument(alert));
}

const TRIAL_MESSAGE =
  "This is a trial message. An alert will come here when a backup fails, and nothing when all goes well.";

/** The request that tries a channel, once, when a person asks for it: the only message that is not a failure. */
export function alertTrialRequest(format: AlertFormat, now: Date): AlertRequest {
  const time = now.toISOString();
  return channelRequest(format, `Pitrus: ${TRIAL_MESSAGE}\ntrial, ${time}`, {
    kind: "trial",
    message: TRIAL_MESSAGE,
    time,
  });
}

/** When the same failure, at the same place, alerts again: after six hours, as long as it lasts. */
export const ALERT_REPEAT = 6 * 3_600_000;

/** What identifies the same failure at the same place, to alert on it once and repeat it only after a while. */
export function alertKey(alert: Pick<Alert, "kind" | "agent" | "database">): string {
  return `${alert.kind}/${alert.agent ?? ""}/${alert.database ?? ""}`;
}

/**
 * The alerts to send now among those whose failure goes on, and when each failure last alerted, from when they last
 * did: a failure alerts once, then again only after `repeat` while it lasts; one that is over is forgotten, so that it
 * alerts at once if it comes back. Nothing says that a failure is over.
 */
export function alertsDue(
  failing: readonly Alert[],
  sent: Readonly<Record<string, string>>,
  now: Date,
  repeat = ALERT_REPEAT,
): { readonly due: readonly Alert[]; readonly sent: Readonly<Record<string, string>> } {
  const due: Alert[] = [];
  const next: Record<string, string> = {};
  for (const alert of failing) {
    const key = alertKey(alert);
    if (key in next) continue;
    const last = sent[key] === undefined ? Number.NaN : Date.parse(sent[key]);
    if (Number.isNaN(last) || now.getTime() - last >= repeat || now.getTime() < last) {
      due.push(alert);
      next[key] = now.toISOString();
    } else {
      next[key] = new Date(last).toISOString();
    }
  }
  return { due, sent: next };
}
