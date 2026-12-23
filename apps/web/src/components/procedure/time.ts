// The times of a procedure's page, in the time of this device: a minute as its head and its cards show it, the day
// and the time without the year ("21 Dec at 17:22"), and the same minute in UTC.
import type { MessageKey } from "../../i18n/messages.js";

/** What a time is put into words with: the texts of the interface, and the language of this device. */
export interface TimeWords {
  readonly t: (key: MessageKey, values?: Record<string, string | number>) => string;
  readonly locale: string;
}

/** A minute in UTC, shown in the time of this device, without the year: the day, the month and the time. */
export function shortMinute(iso: string, words: TimeWords): string {
  const at = new Date(iso);
  const date = new Intl.DateTimeFormat(words.locale, { day: "numeric", month: "short" }).format(at);
  const time = new Intl.DateTimeFormat(words.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    at,
  );
  return words.t("procedure.atMinute", { date, time });
}

/** The time of a minute in UTC alone, as a restored database's card shows it after the local one. */
export function utcTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** A minute in the time of this device with its date and year, as a restored database's card shows it. */
export function longMinute(iso: string, words: TimeWords): string {
  const at = new Date(iso);
  const date = new Intl.DateTimeFormat(words.locale, { day: "numeric", month: "short", year: "numeric" }).format(at);
  const time = new Intl.DateTimeFormat(words.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    at,
  );
  return words.t("procedure.atMinute", { date, time });
}
