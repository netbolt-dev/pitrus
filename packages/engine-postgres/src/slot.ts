// The agent's replication slot as the database reports it: whether the database dropped log it held for the agent,
// and how much it holds (docs/adr/0013-postgresql-engine.md, docs/adr/0021).

import type { DatabaseAccess } from "@pitrus/core";

import { libpqEnvironment } from "./connection.js";
import { ToolError, type ToolRunner } from "./tools.js";

/** How long a statement of the reading may run, and how long the reading waits for psql before stopping it. */
const STATEMENT_TIMEOUT_MS = 10_000;
export const SLOT_READING_TIMEOUT_MS = 30_000;

/** What the database says of the agent's slot. */
export interface SlotReading {
  /** `wal_status`: `lost` once the database dropped log the slot held, past `max_slot_wal_keep_size`. */
  readonly status: string;
  /** How many bytes of log the slot holds, unknown on a standby. */
  readonly retainedBytes?: number;
}

/** The SQL that reads the agent's slot: its state of the log it holds, and how much it holds, in bytes. */
export function slotQuery(slot: string): string {
  const name = `'${slot.replaceAll("'", "''")}'`;
  return [
    "SELECT wal_status, COALESCE(CASE WHEN pg_catalog.pg_is_in_recovery() THEN NULL",
    "ELSE pg_catalog.pg_wal_lsn_diff(pg_catalog.pg_current_wal_lsn(), restart_lsn) END::bigint::text, '')",
    `FROM pg_catalog.pg_replication_slots WHERE slot_name = ${name}`,
  ].join(" ");
}

/**
 * Reads the agent's slot, or undefined when there is none. The session is the one the capture reads the server's clock
 * with: replication in database mode, which a smart shutdown does not wait for, and which the access rule lets the
 * agent's role open on the database postgres; hardened as it is, with catalog names only, read only, and a statement
 * that cannot hang. A database that accepts the connection and never answers stops psql: the reading fails. So does
 * a reading whose signal aborts, as when the capture that reads stops.
 */
export async function readSlot(
  tools: ToolRunner,
  access: DatabaseAccess,
  slot: string,
  { timeoutMs = SLOT_READING_TIMEOUT_MS, signal }: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<SlotReading | undefined> {
  const environment = {
    ...libpqEnvironment(access),
    PGOPTIONS:
      `-c search_path=pg_catalog,pg_temp -c statement_timeout=${String(STATEMENT_TIMEOUT_MS)} ` +
      "-c lock_timeout=5000 -c default_transaction_read_only=on",
  };
  const running = tools(
    "psql",
    ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", "dbname=postgres replication=database", "-c", slotQuery(slot)],
    environment,
  );
  const interrupt = (): void => {
    running.interrupt();
  };
  const timer = setTimeout(interrupt, timeoutMs);
  signal?.addEventListener("abort", interrupt, { once: true });
  if (signal?.aborted === true) interrupt();
  let output: string;
  try {
    output = (await new Response(running.stdout).text()).trim();
    const { code, stderr } = await running.exit;
    if (code !== 0) throw new ToolError("psql", code, stderr, environment);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", interrupt);
  }
  if (output === "") return undefined;
  const [status = "", retained] = output.split("|");
  return { status, ...(retained === undefined || retained === "" ? {} : { retainedBytes: Number(retained) }) };
}
