// The gestures of a restore to the minute and of its discard at the interface, and what a trial checks around them:
// rows written a minute apart, the restore window that reaches them, the rows the restored database holds. The trials
// that restore through the interface use them, `s17` and `s22`. Every request to Pitrus goes from the page, never from
// Node: the browser alone reaches a host the trial maps (src/browser.ts).
import { expect as expectPage, type Page } from "@playwright/test";

import type { LiveClient } from "./access.js";
import { runOnce } from "./compose.js";
import { type Json, record, servicesOf, sleep, text } from "./dokploy.js";
import { finishProcedure, FR, type ProcedureTexts, T } from "./interface.js";
import { ONCE_CONFIRMED } from "./sign-in.js";

const MINUTE = 60_000;

/** The texts of the restore and the discard the person reads, in one language (apps/web/src/i18n). */
export interface RestoreTexts {
  readonly procedure: ProcedureTexts;
  readonly language: string;
  readonly day: string;
  readonly time: string;
  readonly mainPassword: string;
  readonly kindRestore: string;
  readonly kindDiscard: string;
  readonly discardConfirm: string;
  readonly discardDone: string;
  /** The menu of a restored database's row, named after it, and its action that discards it. */
  readonly more: string;
  readonly discard: string;
}

export const ENGLISH: RestoreTexts = {
  procedure: T,
  language: "English",
  day: "Day",
  time: "Time",
  mainPassword: "Main password",
  kindRestore: "Restoring a database",
  kindDiscard: "Discarding a restored database",
  discardConfirm: "Discard the restored database",
  discardDone: "The restored database was deleted with its data. The original and its backups were not touched.",
  more: "More actions for {name}",
  discard: "Discard",
};

export const FRENCH: RestoreTexts = {
  procedure: FR,
  language: "Français",
  day: "Jour",
  time: "Heure",
  mainPassword: "Mot de passe principal",
  kindRestore: "Restauration d'une base",
  kindDiscard: "Rangement d'une base restaurée",
  discardConfirm: "Ranger la base restaurée",
  discardDone:
    "La base restaurée a été supprimée avec ses données. L'originale et ses sauvegardes n'ont pas été touchées.",
  more: "Autres actions pour {name}",
  discard: "Ranger",
};

/** Where a trial runs its SQL: the keys it reads and runs with, its environment, and the names of its jobs. */
export interface SqlPlace {
  /** Reads the database's settings, its main password included. */
  readonly owner: LiveClient;
  /** Runs the job. */
  readonly member: LiveClient;
  readonly environmentId: string;
  /** The start of each job's name, such as `s22-sql-<run>`. */
  readonly jobPrefix: string;
  /** What the jobs are, as Dokploy shows it. */
  readonly description: string;
  /** The remote server of the databases, if any: the jobs run there, on its `dokploy-network`. */
  readonly serverId?: string;
}

/** A database as the owner reads it on Dokploy. */
export async function dokployDatabase(owner: LiveClient, postgresId: string): Promise<Json> {
  return record(await owner.get("postgres.one", { postgresId }), "database");
}

/** The database of a name in an environment, if there is one. */
export async function databaseNamed(owner: LiveClient, environmentId: string, name: string): Promise<Json | undefined> {
  return (await servicesOf(owner, environmentId, "postgres")).find((service) => text(service, "name") === name);
}

/**
 * Runs one SQL statement in a database through its main account, from a job on the database's own image on the
 * platform's network, and returns its answer on one line. The password goes through the job's environment.
 */
export async function runSql(place: SqlPlace, postgresId: string, statement: string, what: string): Promise<string> {
  const database = await dokployDatabase(place.owner, postgresId);
  const host = text(database, "appName");
  const user = text(database, "databaseUser");
  const name = text(database, "databaseName");
  const script =
    `i=0; until pg_isready -q -h ${host} -U ${user} -d ${name} || [ "$i" -ge 180 ]; do i=$((i + 1)); sleep 1; done; ` +
    `printf 'sql-answer %s\\n' "$(psql -X -q -At -v ON_ERROR_STOP=1 -h ${host} -U ${user} -d ${name} -c "$SQL" | ` +
    `tr '\\n' ' ')"`;
  const lines = await runOnce(place.member, {
    environmentId: place.environmentId,
    ...(place.serverId === undefined ? {} : { serverId: place.serverId }),
    name: `${place.jobPrefix}-${what}`,
    description: place.description,
    composeFile: [
      "services:",
      "  sql:",
      `    image: ${JSON.stringify(text(database, "dockerImage"))}`,
      '    restart: "no"',
      "    environment:",
      '      SQL: "${SQL}"',
      '      PGPASSWORD: "${PGPASSWORD}"',
      `    command: ["sh", "-c", ${JSON.stringify(script.replaceAll("$", "$$$$"))}]`,
      "    networks: [dokploy-network]",
      "networks:",
      "  dokploy-network:",
      "    external: true",
      "",
    ].join("\n"),
    env: [`SQL=${JSON.stringify(statement)}`, `PGPASSWORD=${JSON.stringify(text(database, "databasePassword"))}`].join(
      "\n",
    ),
    container: "sql",
    timeoutMs: 600_000,
  });
  const answer = lines.find((line) => line.startsWith("sql-answer "));
  if (answer === undefined) throw new Error(`No answer from the database for ${what}:\n${lines.join("\n")}`);
  return answer.slice("sql-answer ".length).trim();
}

/** Writes one row of a batch in the table `rows`, after a statement if any, and returns the time of its commit. */
export async function writeRow(place: SqlPlace, postgresId: string, batch: number, before = ""): Promise<Date> {
  const answer = await runSql(
    place,
    postgresId,
    "CREATE TABLE IF NOT EXISTS rows (id bigserial PRIMARY KEY, batch int NOT NULL, at timestamptz NOT NULL); " +
      before +
      `INSERT INTO rows (batch, at) VALUES (${String(batch)}, clock_timestamp()) ` +
      "RETURNING (extract(epoch FROM at) * 1000)::bigint",
    `write-${String(batch)}`,
  );
  return new Date(Number(answer.split(" ").at(-1)));
}

/** The first whole minute after an instant: a restore to it holds every commit before the instant. */
export function minuteAfter(at: Date): Date {
  return new Date(Math.floor(at.getTime() / MINUTE) * MINUTE + MINUTE);
}

/** Waits until a whole minute after an instant has passed, and a few seconds more. */
export async function waitPast(at: Date): Promise<void> {
  await sleep(Math.max(0, at.getTime() + 5000 - Date.now()));
}

/** The identifier Pitrus gives a protected database. */
export async function protectedDatabaseId(page: Page, name: string): Promise<string> {
  const id = await page.evaluate(async (wanted) => {
    const answer = (await (await fetch("/api/databases")).json()) as { databases: { id: string; name: string }[] };
    return answer.databases.find((database) => database.name === wanted)?.id;
  }, name);
  if (id === undefined) throw new Error("Pitrus does not list the protected database.");
  return id;
}

/** The ranges of a database's restore window as the monitoring of Pitrus reads it, the repository read again first. */
export async function windowRanges(page: Page, databaseId: string): Promise<{ start: number; end: number }[]> {
  // The restore screen asks for a reading of the repository each time it opens.
  await page.goto(`/databases/${databaseId}/restore`);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const view = (await page.evaluate(async () => (await fetch("/api/monitoring")).json())) as {
    // No window, `null`, until the first full backup of the database ends.
    agents?: { databases: { database: string; window: { start: string; end: string }[] | null }[] }[];
  };
  return (view.agents ?? [])
    .flatMap((agent) => agent.databases)
    .filter((database) => database.database === databaseId)
    .flatMap((database) =>
      (database.window ?? []).map((range) => ({ start: Date.parse(range.start), end: Date.parse(range.end) })),
    );
}

/** The end of a database's restore window, none before its first full backup ends. */
export async function windowEnd(page: Page, databaseId: string): Promise<Date | undefined> {
  const ends = (await windowRanges(page, databaseId)).map((range) => range.end);
  return ends.length === 0 ? undefined : new Date(Math.max(...ends));
}

/** Whether one of the ranges of a window holds an instant. */
export function windowHolds(ranges: readonly { start: number; end: number }[], at: Date): boolean {
  return ranges.some((range) => range.start <= at.getTime() && at.getTime() <= range.end);
}

/** Waits until the restore window reaches an instant, and gives its ranges then. */
export async function windowReaches(
  page: Page,
  databaseId: string,
  at: Date,
  what: string,
): Promise<{ start: number; end: number }[]> {
  const deadline = Date.now() + 1_200_000;
  for (;;) {
    const ranges = await windowRanges(page, databaseId);
    if (ranges.some((range) => range.end >= at.getTime())) return ranges;
    if (Date.now() > deadline) {
      throw new Error(`The restore window did not reach ${at.toISOString()} for ${what}.`);
    }
    await sleep(20_000);
  }
}

/** `HH:MM` of an instant, in a time zone. */
export function clock(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    at,
  );
}

/** Types a minute in the date-time picker, in the person's time zone. */
export async function chooseMinute(page: Page, texts: RestoreTexts, at: Date, timeZone: string): Promise<void> {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const day = page.getByRole("group", { name: texts.day });
  for (const part of ["month", "day", "year"]) {
    await day.locator(`[data-reka-date-field-segment="${part}"]`).focus();
    await page.keyboard.type(parts[part] ?? "");
  }
  const time = page.getByRole("group", { name: texts.time });
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type(parts.hour ?? "");
  await time.locator('[data-reka-time-field-segment="minute"]').focus();
  await page.keyboard.type(parts.minute ?? "");
}

/** Where the procedures of a trial run, as `finishProcedure` takes it. */
type ProcedurePlace = Parameters<typeof finishProcedure>[1];

/** What a restore to a minute takes. */
export interface RestoreOptions {
  readonly texts: RestoreTexts;
  readonly target: Date;
  readonly timeZone: string;
  readonly place: ProcedurePlace;
  readonly what: string;
  /** The rows the summary shows in the table `rows`. */
  readonly rows: number;
  readonly mainPassword?: string;
  /** The database among several; without it, the first one listed. */
  readonly databaseId?: string;
}

/**
 * Restores a protected database to a minute, confirmed in local time and in UTC, and gives the name of the restored
 * database once its summary shows `rows` rows in the table `rows`.
 */
export async function restoreToMinute(page: Page, options: RestoreOptions): Promise<string> {
  await startRestore(page, options);
  await finishProcedure(page, options.place, `${options.what}: the restore`, options.texts.procedure);
  return restoredOf(page, options.texts, options.rows);
}

/**
 * Starts the restore of a protected database to a minute, confirmed in local time and in UTC, and leaves the page on
 * the procedure, until it finishes.
 */
export async function startRestore(page: Page, options: RestoreOptions): Promise<void> {
  const { texts, target, timeZone } = options;
  if (options.databaseId === undefined) {
    await page.goto("/databases");
    await page.getByTestId("databases").getByTestId("restore").click();
  } else {
    await page.goto(`/databases/${options.databaseId}/restore`);
  }
  await expectPage(page.getByTestId("restore-window")).toBeVisible({ timeout: 30_000 });
  await chooseMinute(page, texts, target, timeZone);
  // A minute the window covers: the picker keeps it, and the restore can start.
  await expectPage(page.getByTestId("restore-submit")).toBeEnabled();
  if (options.mainPassword !== undefined) await page.getByLabel(texts.mainPassword).fill(options.mainPassword);
  await page.getByTestId("restore-submit").click();
  const dialog = page.getByRole("dialog");
  await expectPage(dialog.getByTestId("restore-confirm-utc")).toContainText(clock(target, "UTC"));
  await expectPage(dialog.getByTestId("restore-confirm-local")).toContainText(clock(target, timeZone));
  await dialog.getByTestId("restore-confirm").click();
  await expectPage(page.getByText(texts.kindRestore, { exact: true })).toBeVisible(ONCE_CONFIRMED);
}

/** On the page of a finished restore: the restored database's name, once its summary shows `rows` rows in `rows`. */
export async function restoredOf(page: Page, texts: RestoreTexts, rows: number): Promise<string> {
  await expectPage(page.getByTestId("restored-card")).toBeVisible({ timeout: 30_000 });
  const restoredName = (await page.getByTestId("restored-name").textContent())?.trim() ?? "";
  const row = page.getByTestId("restore-summary").locator('[data-table="rows"]');
  await expectPage(row.getByRole("cell").last()).toHaveText(String(rows));
  return restoredName;
}

/** Discards a restored database, once its name is typed. */
export async function discardRestored(
  page: Page,
  options: {
    readonly texts: RestoreTexts;
    readonly restoredName: string;
    readonly place: ProcedurePlace;
    readonly what: string;
  },
): Promise<void> {
  await startDiscard(page, options.texts, options.restoredName);
  await finishProcedure(page, options.place, `${options.what}: the discard`, options.texts.procedure);
  await expectPage(page.getByText(options.texts.discardDone)).toBeVisible({ timeout: 30_000 });
}

/** Starts the discard of a restored database, once its name is typed, and leaves the page on the procedure. */
export async function startDiscard(page: Page, texts: RestoreTexts, restoredName: string): Promise<void> {
  await page.goto("/databases");
  await page
    .getByTestId("restored-databases")
    .locator(`[data-restored="${restoredName}"]`)
    .getByRole("button", { name: texts.more.replace("{name}", restoredName), exact: true })
    .click();
  // An action that asks a confirmation ends its name with an ellipsis.
  await page.getByRole("menuitem", { name: texts.discard }).click();
  const confirmation = page.getByRole("alertdialog");
  await confirmation.getByRole("textbox").fill(restoredName);
  await confirmation.getByRole("button", { name: texts.discardConfirm }).click();
  await expectPage(page.getByText(texts.kindDiscard, { exact: true })).toBeVisible(ONCE_CONFIRMED);
}
