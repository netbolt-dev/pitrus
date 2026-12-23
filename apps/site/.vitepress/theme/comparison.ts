// The comparison of Pitrus with the other ways to back up the PostgreSQL databases of Dokploy: the tools in columns,
// Pitrus first, and the criteria in rows, grouped, each the benefit a person running Dokploy looks for. The answer of
// each cell comes with the official source that proves it, as read on SOURCES_READ; the texts, and the note that
// qualifies a cell, are in each language's SiteTexts (`comparison`). A cell no official source settles is "unknown",
// never a guess.

/** The date the sources of the cells were read, in ISO form, unless a cell gives its own (`read`). */
export const SOURCES_READ = "2026-12-21";

export const TOOLS = ["pitrus", "dokploy", "databasus", "pgbackrest", "walg", "barman"] as const;

export type ToolId = (typeof TOOLS)[number];

/** The names of the tools, the same in every language; the tab of Dokploy is named in each language's texts. */
export const TOOL_NAMES: Record<Exclude<ToolId, "dokploy">, string> = {
  pitrus: "Pitrus",
  databasus: "Databasus",
  pgbackrest: "pgBackRest",
  walg: "WAL-G",
  barman: "Barman",
};

export type CellValue = "yes" | "partial" | "no" | "unknown";

/**
 * The names of tools and products the criteria and notes give, the same in every language. A word longer than its
 * column breaks (ComparisonTable.vue): the table sets each name apart, whole on its line.
 */
export const PRODUCT_NAMES: readonly string[] = [
  ...Object.values(TOOL_NAMES),
  "Dokploy",
  "PostgreSQL",
  "PostGIS",
  "pgvector",
  "TimescaleDB",
  "WarehousePG",
  "MySQL",
  "SQL Server",
  "OpenPGP",
  "Nagios",
];

const NAME_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(${[...PRODUCT_NAMES]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("|")})(?![\\p{L}\\p{N}])`,
  "u",
);

/** A text cut into its runs of words and its product names, in order. */
export function nameParts(text: string): { readonly text: string; readonly name: boolean }[] {
  return text
    .split(NAME_PATTERN)
    .map((part, index) => ({ text: part, name: index % 2 === 1 }))
    .filter((part) => part.text !== "");
}

export const GROUPS = {
  dokploy: ["anyImage", "nothingInContainer", "noSsh", "guidedRestore"],
  recovery: ["pointInTime", "nextToOriginal", "lostServer", "checkBefore", "switchover"],
  security: ["encrypted", "writerCannotRead", "tampering"],
  operations: ["alerts", "restorable", "otherEngines"],
  limits: ["record", "parallel", "resume", "inPlace", "otherPlatforms"],
} as const;

export type GroupId = keyof typeof GROUPS;

export type RowId = (typeof GROUPS)[GroupId][number];

export interface Cell {
  readonly value: CellValue;
  /** The official page that proves the answer. */
  readonly source: string;
  /** Whether the texts have a note under the cell, by `<row>.<tool>`. */
  readonly note?: true;
  /** The date its source was read, in ISO form, when it is not SOURCES_READ. */
  readonly read?: string;
}

const PITRUS_HOW = "/how-it-works";
const PITRUS_SECURITY = "/security";
const PGBR_GUIDE = "https://pgbackrest.org/user-guide.html";
const PGBR_COMMAND = "https://pgbackrest.org/command.html";
const PGBR_CONFIG = "https://pgbackrest.org/configuration.html";
/**
 * Dokploy restores a backup file only into the service it is named after (`assertBackupFileInService` checks the
 * file's folder since v0.31.1, and its name since v0.31.8): into any existing database of that service, never into
 * another service. After the server is lost, a new service given the lost one's app name takes back only the backups
 * written without a prefix, whose folder is that app name.
 */
const DOKPLOY_RESTORE_CHECK =
  "https://github.com/Dokploy/dokploy/blob/v0.31.12/apps/dokploy/server/api/routers/backup.ts#L661-L684";
/** The restore itself: `pg_restore` into the database the person names, in the service's container. */
const DOKPLOY_RESTORE_INTO =
  "https://github.com/Dokploy/dokploy/blob/v0.31.12/packages/server/src/utils/restore/utils.ts#L14";

export const CELLS: Record<RowId, Record<ToolId, Cell>> = {
  anyImage: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#protecting-a-database`, note: true, read: "2026-12-23" },
    dokploy: {
      value: "yes",
      source: "https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/backups/utils.ts",
    },
    databasus: { value: "yes", source: "https://databasus.com/faq/", note: true },
    pgbackrest: { value: "no", source: `${PGBR_GUIDE}#quickstart/configure-archiving`, note: true },
    walg: {
      value: "partial",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#wal-receive",
      note: true,
    },
    barman: {
      value: "yes",
      source:
        "https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html#scenario-1-backup-via-streaming-protocol",
      note: true,
    },
  },
  nothingInContainer: {
    pitrus: { value: "yes", source: `${PITRUS_SECURITY}#how-the-backups-are-protected` },
    dokploy: {
      value: "yes",
      source: "https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/backups/utils.ts",
    },
    databasus: { value: "yes", source: "https://databasus.com/faq/", read: "2026-12-23" },
    pgbackrest: { value: "no", source: `${PGBR_GUIDE}#repo-host/config`, note: true, read: "2026-12-23" },
    walg: {
      value: "partial",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#remote-backup",
      note: true,
    },
    barman: {
      value: "yes",
      source:
        "https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html#scenario-1-backup-via-streaming-protocol",
      note: true,
    },
  },
  noSsh: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#what-goes-through-dokploy` },
    dokploy: { value: "yes", source: "https://docs.dokploy.com/docs/core/databases/backups" },
    databasus: { value: "partial", source: "https://databasus.com/faq/", note: true },
    pgbackrest: { value: "no", source: PGBR_COMMAND, note: true },
    walg: {
      value: "no",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/README.md#installation",
      note: true,
    },
    barman: {
      value: "no",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#remote-recovery",
      note: true,
    },
  },
  guidedRestore: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#restoring` },
    dokploy: { value: "yes", source: "https://docs.dokploy.com/docs/core/databases/restore", note: true },
    databasus: { value: "partial", source: "https://databasus.com/faq/", note: true },
    pgbackrest: { value: "no", source: `${PGBR_GUIDE}#quickstart/perform-restore`, note: true },
    walg: { value: "no", source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#backup-fetch" },
    barman: {
      value: "no",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html",
      note: true,
      read: "2026-12-23",
    },
  },
  pointInTime: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#restoring`, note: true },
    dokploy: {
      value: "no",
      source: "https://docs.dokploy.com/docs/core/databases/restore",
      note: true,
      read: "2026-12-23",
    },
    databasus: { value: "yes", source: "https://databasus.com/faq/", note: true },
    pgbackrest: { value: "yes", source: `${PGBR_GUIDE}#pitr` },
    walg: { value: "yes", source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#wal-fetch" },
    barman: {
      value: "yes",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#point-in-time-recovery",
    },
  },
  nextToOriginal: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#restoring` },
    dokploy: { value: "partial", source: DOKPLOY_RESTORE_INTO, note: true, read: "2026-12-23" },
    databasus: {
      value: "partial",
      source: "https://github.com/databasus/databasus/blob/main/openspec/specs/restores/spec.md",
      note: true,
      read: "2026-12-23",
    },
    pgbackrest: {
      value: "yes",
      source: "https://pgbackrest.org/faq.html#self-contained-backup",
      note: true,
      read: "2026-12-23",
    },
    walg: {
      value: "yes",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#backup-fetch",
      note: true,
      read: "2026-12-23",
    },
    barman: {
      value: "yes",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#local-recovery",
      note: true,
      read: "2026-12-23",
    },
  },
  lostServer: {
    pitrus: {
      value: "no",
      source: "/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases",
      note: true,
      read: "2026-12-23",
    },
    dokploy: { value: "partial", source: DOKPLOY_RESTORE_CHECK, note: true, read: "2026-12-23" },
    databasus: {
      value: "yes",
      source: "https://github.com/databasus/databasus/blob/main/openspec/specs/restores/spec.md#purpose",
      note: true,
      read: "2026-12-23",
    },
    pgbackrest: { value: "yes", source: `${PGBR_GUIDE}#concept/restore`, note: true, read: "2026-12-23" },
    walg: {
      value: "yes",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#backup-fetch",
      note: true,
      read: "2026-12-23",
    },
    barman: {
      value: "yes",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#remote-recovery",
      note: true,
      read: "2026-12-23",
    },
  },
  checkBefore: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#switching-over` },
    dokploy: {
      value: "partial",
      source: "https://docs.dokploy.com/docs/core/databases/restore",
      note: true,
      read: "2026-12-23",
    },
    databasus: {
      value: "partial",
      source: `https://github.com/databasus/databasus/blob/main/openspec/specs/restores/spec.md#purpose`,
      note: true,
      read: "2026-12-23",
    },
    pgbackrest: {
      value: "partial",
      source: `${PGBR_COMMAND}#command-restore/category-command/option-target-action`,
      note: true,
    },
    walg: {
      value: "partial",
      source: "https://www.postgresql.org/docs/current/runtime-config-wal.html#GUC-RECOVERY-TARGET-ACTION",
      note: true,
    },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#point-in-time-recovery",
      note: true,
    },
  },
  switchover: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#switching-over` },
    dokploy: { value: "no", source: "https://docs.dokploy.com/docs/core/databases/restore" },
    databasus: {
      value: "no",
      source: `https://github.com/databasus/databasus/blob/main/openspec/specs/restores/spec.md#purpose`,
      read: "2026-12-23",
    },
    pgbackrest: { value: "no", source: PGBR_COMMAND },
    walg: { value: "no", source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md" },
    barman: { value: "no", source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html" },
  },
  encrypted: {
    pitrus: { value: "yes", source: `${PITRUS_SECURITY}#how-the-backups-are-protected` },
    dokploy: { value: "yes", source: "https://docs.dokploy.com/docs/core/actions#encryption", note: true },
    databasus: {
      value: "yes",
      source: "https://github.com/databasus/databasus/blob/main/openspec/specs/backup-encryption/spec.md",
      note: true,
    },
    pgbackrest: { value: "yes", source: `${PGBR_CONFIG}#section-repository/option-repo-cipher-type`, note: true },
    walg: { value: "yes", source: "https://github.com/wal-g/wal-g/blob/master/docs/README.md#encryption", note: true },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/backup.html#backup-encryption",
      note: true,
    },
  },
  writerCannotRead: {
    pitrus: { value: "yes", source: `${PITRUS_SECURITY}#how-the-backups-are-protected` },
    dokploy: { value: "no", source: "https://docs.dokploy.com/docs/core/actions#encryption", note: true },
    databasus: {
      value: "no",
      source: "https://github.com/databasus/databasus/blob/main/openspec/specs/backup-encryption/spec.md",
      note: true,
    },
    pgbackrest: { value: "no", source: `${PGBR_CONFIG}#section-repository/option-repo-cipher-pass`, note: true },
    walg: { value: "yes", source: "https://github.com/wal-g/wal-g/blob/master/docs/README.md#encryption", note: true },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/backup.html#gpg",
      note: true,
      read: "2026-12-23",
    },
  },
  tampering: {
    pitrus: { value: "yes", source: `${PITRUS_SECURITY}#how-the-backups-are-protected` },
    dokploy: { value: "partial", source: "https://rclone.org/crypt/", note: true, read: "2026-12-23" },
    databasus: {
      value: "partial",
      source: "https://github.com/databasus/databasus/blob/main/openspec/specs/backup-encryption/spec.md",
      note: true,
    },
    pgbackrest: { value: "yes", source: "https://pgbackrest.org/#features/backup-integrity", note: true },
    walg: {
      value: "partial",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#wal-verify",
      note: true,
    },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/commands.html#barman-verify-backup",
      note: true,
    },
  },
  alerts: {
    pitrus: { value: "yes", source: `${PITRUS_HOW}#monitoring` },
    dokploy: {
      value: "partial",
      source: "https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/backups/postgres.ts",
      note: true,
    },
    databasus: { value: "yes", source: "https://databasus.com/notifiers" },
    pgbackrest: { value: "no", source: `${PGBR_GUIDE}#monitor` },
    walg: { value: "no", source: "https://github.com/wal-g/wal-g/blob/master/docs/README.md#monitoring", note: true },
    barman: {
      value: "no",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/barman_check.html",
      note: true,
    },
  },
  restorable: {
    pitrus: { value: "partial", source: `${PITRUS_HOW}#monitoring`, note: true, read: "2026-12-23" },
    dokploy: { value: "no", source: "https://docs.dokploy.com/docs/core/databases/backups" },
    databasus: { value: "yes", source: "https://databasus.com/restore-verification", note: true },
    pgbackrest: { value: "partial", source: `${PGBR_COMMAND}#command-verify`, note: true },
    walg: {
      value: "partial",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#wal-verify",
      note: true,
    },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/commands.html#barman-check-backup",
      note: true,
    },
  },
  otherEngines: {
    pitrus: { value: "no", source: PITRUS_HOW },
    dokploy: { value: "yes", source: "https://docs.dokploy.com/docs/core/databases/backups" },
    databasus: { value: "yes", source: "https://github.com/databasus/databasus#readme" },
    pgbackrest: { value: "no", source: "https://pgbackrest.org/" },
    walg: { value: "yes", source: "https://github.com/wal-g/wal-g/blob/master/docs/README.md", note: true },
    barman: {
      value: "no",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/warehousepg.html",
      note: true,
      read: "2026-12-23",
    },
  },
  record: {
    pitrus: { value: "no", source: "/releases", note: true },
    dokploy: {
      value: "yes",
      source: "https://github.com/Dokploy/dokploy/releases/tag/v0.0.1",
      note: true,
      read: "2026-12-23",
    },
    databasus: {
      value: "no",
      source: "https://github.com/databasus/databasus/releases/tag/v0.1.0",
      note: true,
      read: "2026-12-23",
    },
    pgbackrest: { value: "yes", source: "https://pgbackrest.org/release.html#0.10", note: true },
    walg: { value: "yes", source: "https://github.com/wal-g/wal-g/releases/tag/v0.1.0", note: true },
    barman: { value: "yes", source: "https://docs.pgbarman.org/release/3.21.0/releases/index.html", note: true },
  },
  parallel: {
    pitrus: { value: "no", source: "/comparison#pitrus" },
    dokploy: {
      value: "no",
      source: "https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/restore/utils.ts",
    },
    databasus: {
      value: "partial",
      source:
        "https://github.com/databasus/databasus/blob/main/backend/internal/engines/postgresql/logical/pgrestore/args.go",
      note: true,
    },
    pgbackrest: { value: "yes", source: `${PGBR_GUIDE}#parallel-backup-restore` },
    walg: {
      value: "partial",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#remote-backup",
      note: true,
      read: "2026-12-23",
    },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html#scenario-2-backup-via-rsync-ssh",
      note: true,
    },
  },
  resume: {
    pitrus: { value: "no", source: "/comparison#pitrus" },
    dokploy: {
      value: "no",
      source: "https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/backups/utils.ts",
    },
    databasus: {
      value: "unknown",
      source: "https://github.com/databasus/databasus/blob/main/openspec/specs/backup-streaming/spec.md",
    },
    pgbackrest: { value: "yes", source: `${PGBR_GUIDE}#restore/option-delta` },
    walg: {
      value: "partial",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#catchup-push",
      note: true,
      read: "2026-12-23",
    },
    barman: {
      value: "partial",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#delta-recovery",
      note: true,
    },
  },
  inPlace: {
    pitrus: { value: "no", source: `${PITRUS_HOW}#switching-over`, note: true },
    dokploy: {
      value: "yes",
      source: "https://github.com/Dokploy/dokploy/blob/canary/packages/server/src/utils/restore/utils.ts",
      note: true,
    },
    databasus: {
      value: "partial",
      source:
        "https://github.com/databasus/databasus/blob/main/backend/internal/engines/postgresql/logical/pgrestore/args.go",
      note: true,
    },
    pgbackrest: { value: "yes", source: `${PGBR_GUIDE}#repo-host/perform-restore` },
    walg: {
      value: "yes",
      source: "https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md#backup-fetch",
      note: true,
    },
    barman: {
      value: "yes",
      source: "https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html#delta-recovery",
      note: true,
    },
  },
  otherPlatforms: {
    pitrus: { value: "no", source: "/comparison#pitrus" },
    dokploy: { value: "no", source: "https://docs.dokploy.com/docs/core/databases/backups" },
    databasus: { value: "yes", source: "https://github.com/databasus/databasus#readme" },
    pgbackrest: { value: "yes", source: `${PGBR_GUIDE}#introduction` },
    walg: { value: "yes", source: "https://github.com/wal-g/wal-g/blob/master/docs/README.md#installation" },
    barman: { value: "yes", source: "https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html" },
  },
};
