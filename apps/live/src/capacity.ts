// The capacity of the test server (S27): what a probe job reads of the machine through Dokploy,
// without SSH (its processors, its memory, its load, the file system of Docker's volumes), and how many trials it
// takes at once, from what one trial uses.

/** The marker of the lines the probe prints. */
export const CAPACITY_MARKER = "pitrus-capacity";

/** The probe's script, for `sh` in an image with coreutils: the official `postgres` image has them. */
export const CAPACITY_SCRIPT = [
  `echo "${CAPACITY_MARKER} cores $(nproc)"`,
  "for key in MemTotal MemAvailable SwapTotal SwapFree; do",
  `  echo "${CAPACITY_MARKER} memory $key $(grep "^$key:" /proc/meminfo | tr -s ' ' | cut -d' ' -f2)"`,
  "done",
  `echo "${CAPACITY_MARKER} load $(cut -d' ' -f1-3 /proc/loadavg)"`,
  `echo "${CAPACITY_MARKER} disk $(df -P -k /pitrus-probe | tail -n 1 | tr -s ' ' | cut -d' ' -f2-4)"`,
  "",
].join("\n");

const KIB = 1024;
const GIB = 1024 ** 3;

/** What the probe read, in bytes. */
export interface Capacity {
  readonly cores: number;
  readonly memoryTotal: number;
  readonly memoryAvailable: number;
  readonly swapTotal: number;
  readonly swapFree: number;
  /** The load averages over 1, 5 and 15 minutes. */
  readonly load: readonly [number, number, number];
  /** The file system that holds Docker's volumes. */
  readonly diskTotal: number;
  readonly diskUsed: number;
  readonly diskAvailable: number;
}

/** Reads the probe's lines; fails naming what is missing. */
export function parseCapacity(lines: readonly string[]): Capacity {
  const memory = new Map<string, number>();
  let cores: number | undefined;
  let load: [number, number, number] | undefined;
  let disk: number[] | undefined;
  for (const line of lines) {
    const [marker, kind, ...rest] = line.trim().split(/\s+/u);
    if (marker !== CAPACITY_MARKER) continue;
    if (kind === "cores") cores = Number(rest[0]);
    if (kind === "memory" && rest[0] !== undefined) memory.set(rest[0], Number(rest[1]) * KIB);
    if (kind === "load" && rest.length === 3) load = [Number(rest[0]), Number(rest[1]), Number(rest[2])];
    if (kind === "disk" && rest.length === 3) disk = rest.map((value) => Number(value) * KIB);
  }
  const read = {
    cores,
    memoryTotal: memory.get("MemTotal"),
    memoryAvailable: memory.get("MemAvailable"),
    swapTotal: memory.get("SwapTotal"),
    swapFree: memory.get("SwapFree"),
    load,
    diskTotal: disk?.[0],
    diskUsed: disk?.[1],
    diskAvailable: disk?.[2],
  };
  const missing = Object.entries(read)
    .filter(([, value]) =>
      Array.isArray(value) ? value.some((item) => !Number.isFinite(item)) : !Number.isFinite(value),
    )
    .map(([name]) => name);
  if (missing.length > 0) throw new Error(`The probe did not tell: ${missing.join(", ")}.`);
  return read as Capacity;
}

/**
 * What one trial uses at most, measured on the test server (S27): five databases, the
 * agent, the receiver and a job or two at once. The disk counts the databases, the jobs' work volumes, the restored
 * copies and the empty volumes each run leaves (ADR 0014).
 */
export const PER_TRIAL = { memory: 1.5 * GIB, cores: 1, disk: 5 * GIB } as const;

/** What stays for Dokploy and the rest of the server: its own services, the builds, the shared large database. */
export const RESERVE = { memory: 1 * GIB, disk: 20 * GIB } as const;

/** How many trials the server takes at once, and what bounds it first. */
export function trialsAtOnce(capacity: Capacity): {
  readonly trials: number;
  readonly limitedBy: "memory" | "cores" | "disk";
} {
  const bounds = {
    memory: Math.floor((capacity.memoryAvailable - RESERVE.memory) / PER_TRIAL.memory),
    cores: Math.floor(Math.max(capacity.cores - capacity.load[1], 0) / PER_TRIAL.cores),
    disk: Math.floor((capacity.diskAvailable - RESERVE.disk) / PER_TRIAL.disk),
  };
  const [limitedBy, trials] = (Object.entries(bounds) as ["memory" | "cores" | "disk", number][]).reduce(
    (least, bound) => (bound[1] < least[1] ? bound : least),
  );
  return { trials: Math.max(trials, 0), limitedBy };
}

const gib = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GiB`;

/** The capacity, in a few lines a person reads. */
export function describeCapacity(capacity: Capacity): string[] {
  const { trials, limitedBy } = trialsAtOnce(capacity);
  return [
    `Processors: ${String(capacity.cores)}, load ${capacity.load.join(" / ")} (1, 5, 15 min)`,
    `Memory: ${gib(capacity.memoryTotal)}, ${gib(capacity.memoryAvailable)} available; ` +
      `swap ${gib(capacity.swapTotal)}, ${gib(capacity.swapFree)} free`,
    `Disk of Docker's volumes: ${gib(capacity.diskTotal)}, ${gib(capacity.diskUsed)} used, ` +
      `${gib(capacity.diskAvailable)} available`,
    `Trials at once, from ${gib(PER_TRIAL.memory)}, ${String(PER_TRIAL.cores)} processor and ` +
      `${gib(PER_TRIAL.disk)} each beside a reserve of ${gib(RESERVE.memory)} and ${gib(RESERVE.disk)}: ` +
      `${String(trials)}, bounded by ${limitedBy}`,
  ];
}

/** A row of Docker's use of the disk, as `settings.getDockerDiskUsage` gives it (`docker system df`). */
export interface DiskUsageRow {
  readonly type: string;
  readonly count: string;
  readonly active: string;
  readonly size: string;
  readonly reclaimable: string;
}

const field = (row: Readonly<Record<string, unknown>>, ...names: string[]): string => {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "string" || typeof value === "number") return String(value);
  }
  return "?";
};

/** Reads Docker's use of the disk, by type (images, containers, volumes, build cache); none if Dokploy said nothing. */
export function diskUsage(answer: unknown): DiskUsageRow[] {
  const rows = Array.isArray(answer) ? answer : [];
  return rows
    .filter((row): row is Readonly<Record<string, unknown>> => typeof row === "object" && row !== null)
    .map((row) => ({
      type: field(row, "Type", "type"),
      count: field(row, "TotalCount", "totalCount", "count"),
      active: field(row, "Active", "active"),
      size: field(row, "Size", "size"),
      reclaimable: field(row, "Reclaimable", "reclaimable"),
    }));
}

/** Docker's use of the disk, one line per type. */
export const describeDiskUsage = (rows: readonly DiskUsageRow[]): string[] =>
  rows.map(
    (row) => `Docker ${row.type}: ${row.count}, ${row.active} in use, ${row.size}, reclaimable ${row.reclaimable}`,
  );
