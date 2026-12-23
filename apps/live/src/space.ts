// The probe of disk space on the test Dokploy (docs/adr/0030): a compose service that reads, through Dokploy and with
// nothing placed on the server, the free space of the file system that holds Docker's volumes, and the size of the
// volumes it is given, read-only. Run once, it says how large the large database may be; run during a measure, it
// samples every few seconds until it is deleted.

/** The marker of the lines the probe prints. */
export const SPACE_MARKER = "pitrus-space";

/** A volume the probe measures, mounted read-only: a database's data volume, a job's work volume, the agent's. */
export interface ProbedVolume {
  /** A short name for the lines the probe prints: letters, digits and hyphens. */
  readonly label: string;
  /** The name of the Docker volume. */
  readonly volume: string;
}

/** What a probe service is made of. */
export interface SpaceProbe {
  /** An image with `df`, `du` and `nproc` of GNU coreutils: the official `postgres` image has them. */
  readonly image: string;
  readonly volumes?: readonly ProbedVolume[];
  /** Seconds between two samples of the file system; absent, one sample and the probe ends. */
  readonly everySeconds?: number;
  /** Seconds between two samples of the volumes, which `du` reads whole; `everySeconds` by default. */
  readonly volumeEverySeconds?: number;
}

const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const VOLUME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

function checkProbe(probe: SpaceProbe): void {
  const labels = new Set<string>();
  for (const { label, volume } of probe.volumes ?? []) {
    if (!LABEL.test(label) || labels.has(label)) throw new Error(`"${label}" is not a label the probe takes.`);
    if (!VOLUME.test(volume)) throw new Error(`"${volume}" is not a name of a Docker volume.`);
    labels.add(label);
  }
  for (const seconds of [probe.everySeconds, probe.volumeEverySeconds]) {
    if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < 1)) {
      throw new Error("The probe samples every whole number of seconds, one at least.");
    }
  }
  if (probe.volumeEverySeconds !== undefined && probe.everySeconds === undefined) {
    throw new Error("A probe that samples once reads its volumes once.");
  }
}

/**
 * The script of the probe. Each line: `pitrus-space host <cores> <memory bytes>` once, then
 * `pitrus-space disk <epoch seconds> <total> <used> <available>` for the file system of the volumes, and
 * `pitrus-space volume <epoch seconds> <label> <bytes>` for each volume, in bytes.
 */
export function spaceProbeScript(probe: SpaceProbe): string {
  checkProbe(probe);
  const volumes = (probe.volumes ?? []).map(({ label }) => label);
  const every = probe.everySeconds;
  const volumeEvery = probe.volumeEverySeconds ?? every;
  const lines = [
    "set -eu",
    `echo "${SPACE_MARKER} host $(nproc) $(awk '/^MemTotal:/ { printf "%.0f", $2 * 1024 }' /proc/meminfo)"`,
    "disk() {",
    `  df -P -B1 /pitrus-probe | awk -v now="$(date +%s)" 'NR == 2 { print "${SPACE_MARKER} disk", now, $2, $3, $4 }'`,
    "}",
    "volumes() {",
    "  now=$(date +%s)",
    ...volumes.map(
      (label) =>
        `  echo "${SPACE_MARKER} volume $now ${label} $(du -s -B1 /pitrus-volumes/${label} 2>/dev/null | cut -f1)"`,
    ),
    "  :",
    "}",
  ];
  if (every === undefined) return [...lines, "disk", "volumes", ""].join("\n");
  return [
    ...lines,
    "last=0",
    "while :; do",
    "  disk",
    `  if [ $(( $(date +%s) - last )) -ge ${String(volumeEvery)} ]; then`,
    "    volumes",
    "    last=$(date +%s)",
    "  fi",
    `  sleep ${String(every)}`,
    "done",
    "",
  ].join("\n");
}

/** The compose file of a probe: its own small volume shows the file system of Docker's volumes. */
export function spaceProbeCompose(probe: SpaceProbe): string {
  const script = spaceProbeScript(probe);
  return [
    "services:",
    "  probe:",
    `    image: ${JSON.stringify(probe.image)}`,
    '    restart: "no"',
    // Root reads a database's data folder, which its owner alone may read; every volume it reads is read-only.
    "    user: root",
    `    entrypoint: ["sh", "-c", ${JSON.stringify(script).replaceAll("$", "$$$$")}]`,
    "    volumes:",
    "      - probe:/pitrus-probe",
    ...(probe.volumes ?? []).map(({ label }) => `      - ${label}:/pitrus-volumes/${label}:ro`),
    "volumes:",
    "  probe: {}",
    ...(probe.volumes ?? []).flatMap(({ label, volume }) => [
      `  ${label}:`,
      "    external: true",
      `    name: ${JSON.stringify(volume)}`,
    ]),
    "",
  ].join("\n");
}

/** A sample of the file system of Docker's volumes. */
export interface DiskSample {
  readonly at: Date;
  readonly totalBytes: number;
  readonly usedBytes: number;
  readonly availableBytes: number;
}

/** A sample of a volume. */
export interface VolumeSample {
  readonly at: Date;
  readonly label: string;
  readonly bytes: number;
}

/** What a probe printed. */
export interface SpaceReport {
  readonly host?: { readonly cores: number; readonly memoryBytes: number };
  readonly disk: readonly DiskSample[];
  readonly volumes: readonly VolumeSample[];
}

const count = (text: string | undefined): number | undefined =>
  text !== undefined && /^\d+$/u.test(text) ? Number(text) : undefined;

/** Reads the lines of a probe, ignoring every other line; a volume `du` could not read is left out. */
export function parseSpaceReport(lines: readonly string[]): SpaceReport {
  let host: SpaceReport["host"];
  const disk: DiskSample[] = [];
  const volumes: VolumeSample[] = [];
  for (const line of lines) {
    const words = line.trim().split(/\s+/u);
    if (words[0] !== SPACE_MARKER) continue;
    const numbers = words.slice(2).map(count);
    if (words[1] === "host" && words.length === 4) {
      const [cores, memoryBytes] = numbers;
      if (cores !== undefined && memoryBytes !== undefined) host = { cores, memoryBytes };
    } else if (words[1] === "disk" && words.length === 6) {
      const [at, totalBytes, usedBytes, availableBytes] = numbers;
      if (at !== undefined && totalBytes !== undefined && usedBytes !== undefined && availableBytes !== undefined) {
        disk.push({ at: new Date(at * 1000), totalBytes, usedBytes, availableBytes });
      }
    } else if (words[1] === "volume" && words.length === 5) {
      const at = count(words[2]);
      const bytes = count(words[4]);
      const label = words[3];
      if (at !== undefined && bytes !== undefined && label !== undefined) {
        volumes.push({ at: new Date(at * 1000), label, bytes });
      }
    }
  }
  return { ...(host === undefined ? {} : { host }), disk, volumes };
}

/** The peak of the used space over the samples, and when it was reached; none without samples. */
export function peakUsed(samples: readonly DiskSample[]): DiskSample | undefined {
  return samples.reduce<DiskSample | undefined>(
    (peak, sample) => (peak === undefined || sample.usedBytes > peak.usedBytes ? sample : peak),
    undefined,
  );
}
