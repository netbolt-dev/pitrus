// Measures the encryption of large streams with hybrid post-quantum keys, by the library (age-encryption, through
// the core) and by the age binary: throughput, peak resident memory and CPU, for encryption and decryption.
// The measures of docs/adr/0002-encrypt-streams-with-the-age-library.md come from it.
//
//   pnpm --filter @pitrus/agent bench:encryption [size in GiB, default 4] [runs, default 3] [Node.js options...]
//
// The stream is generated on the fly (head -c from /dev/zero): nothing is written to disk but a throwaway private
// key, removed at the end. Each measured program reads a pipe and writes to one, as the agent will. Decryption reads
// what age encrypts on the fly, upstream in the same pipeline: when the binary decrypts, the binary that encrypts
// upstream can be the slower of the two. The runs of the four cases alternate, so that a change of load on the
// machine spreads over all of them; the load average is printed with each run.
// The Node.js options go to the process of the library alone, a smaller heap for example:
//   pnpm --filter @pitrus/agent bench:encryption 4 3 --max-old-space-size=16
// Needs bash, head, wc, /usr/bin/time (macOS or GNU), and age 1.3 or later.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, loadavg, release, tmpdir, totalmem, type } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ageStreamEncryption } from "@pitrus/core";

const GIB = 1024 ** 3;
const run = promisify(execFile);

const sizeGib = Number(process.argv[2] ?? 4);
const runs = Number(process.argv[3] ?? 3);
const nodeOptions = process.argv.slice(4);
if (
  !(sizeGib > 0) ||
  !Number.isInteger(runs) ||
  runs < 1 ||
  !nodeOptions.every((option) => /^--[\w-]+(=[\w.-]+)?$/u.test(option))
) {
  throw new Error("Usage: bench:encryption [size in GiB] [runs] [Node.js options...]");
}
const size = Math.round(sizeGib * GIB);

interface Measure {
  readonly seconds: number;
  readonly cpuSeconds: number;
  readonly maxResidentBytes: number;
}

// /usr/bin/time: -l on macOS (resident memory in bytes), -v with GNU time (in KiB).
const timeFlag = process.platform === "darwin" ? "-l" : "-v";

function parseTime(stderr: string): Measure {
  const bsd = /([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys/u.exec(stderr);
  const bsdResident = /(\d+)\s+maximum resident set size/u.exec(stderr);
  if (bsd && bsdResident) {
    return {
      seconds: Number(bsd[1]),
      cpuSeconds: Number(bsd[2]) + Number(bsd[3]),
      maxResidentBytes: Number(bsdResident[1]),
    };
  }
  const elapsed = /Elapsed \(wall clock\) time[^:]*: (?:(\d+):)?(\d+):([\d.]+)/u.exec(stderr);
  const user = /User time \(seconds\): ([\d.]+)/u.exec(stderr);
  const system = /System time \(seconds\): ([\d.]+)/u.exec(stderr);
  const resident = /Maximum resident set size \(kbytes\): (\d+)/u.exec(stderr);
  if (elapsed && user && system && resident) {
    return {
      seconds: Number(elapsed[1] ?? 0) * 3600 + Number(elapsed[2]) * 60 + Number(elapsed[3]),
      cpuSeconds: Number(user[1]) + Number(system[1]),
      maxResidentBytes: Number(resident[1]) * 1024,
    };
  }
  throw new Error(`Cannot read the output of /usr/bin/time:\n${stderr}`);
}

const ageVersion = (await run("age", ["--version"])).stdout.trim();
const libraryVersion = (
  JSON.parse(await readFile(new URL("../../../packages/core/package.json", import.meta.url), "utf8")) as {
    dependencies: Record<string, string>;
  }
).dependencies["age-encryption"];

const folder = await mkdtemp(join(tmpdir(), "pitrus-bench-"));
try {
  const { publicKey, privateKey } = await ageStreamEncryption.generateKeyPair();
  const identity = join(folder, "identity.txt");
  await writeFile(identity, `${privateKey.reveal()}\n`, { mode: 0o600 });

  const worker = fileURLToPath(new URL("encryption-worker.ts", import.meta.url));
  const node = [`'${process.execPath}'`, ...nodeOptions, `'${worker}'`].join(" ");
  const source = `head -c ${String(size)} /dev/zero`;
  const time = `/usr/bin/time ${timeFlag}`;
  const encrypted = `${source} | age --encrypt --recipient ${publicKey}`;
  const cases = [
    { tool: "library", step: "encrypt", pipeline: `${source} | ${time} ${node} encrypt ${publicKey}` },
    { tool: "library", step: "decrypt", pipeline: `${encrypted} | ${time} ${node} decrypt '${identity}'` },
    { tool: "binary", step: "encrypt", pipeline: `${source} | ${time} age --encrypt --recipient ${publicKey}` },
    { tool: "binary", step: "decrypt", pipeline: `${encrypted} | ${time} age --decrypt --identity '${identity}'` },
  ] as const;

  console.log(`# Stream encryption, ${String(sizeGib)} GiB, ${String(runs)} runs`);
  console.log(
    `Machine: ${cpus()[0]?.model ?? "unknown"}, ${String(cpus().length)} cores, ` +
      `${String(Math.round(totalmem() / GIB))} GiB, ${type()} ${release()}`,
  );
  console.log(`Node.js ${process.version}, age-encryption ${libraryVersion ?? "unknown"}, age ${ageVersion}`);
  console.log(`Node.js options of the library: ${nodeOptions.length > 0 ? nodeOptions.join(" ") : "none"}`);
  console.log("Keys: hybrid post-quantum (ML-KEM-768 and X25519)\n");

  const results = new Map<string, Measure[]>(cases.map((c) => [`${c.tool} ${c.step}`, []]));
  for (let i = 1; i <= runs; i++) {
    for (const c of cases) {
      const load = loadavg()[0] ?? 0;
      const { stdout, stderr } = await run("bash", ["-c", `set -o pipefail; ${c.pipeline} | wc -c`], {
        maxBuffer: 16 * 1024 * 1024,
      });
      const bytes = Number(stdout.trim());
      if (c.step === "decrypt" ? bytes !== size : bytes <= size) {
        throw new Error(`${c.tool} ${c.step} wrote ${String(bytes)} bytes for ${String(size)}.`);
      }
      const measure = parseTime(stderr);
      results.get(`${c.tool} ${c.step}`)?.push(measure);
      console.log(
        `run ${String(i)}, ${c.tool} ${c.step}: ${(size / 1e6 / measure.seconds).toFixed(0)} MB/s, ` +
          `${(measure.cpuSeconds / sizeGib).toFixed(2)} CPU s/GiB, ` +
          `${(measure.maxResidentBytes / 1024 ** 2).toFixed(0)} MiB resident, load ${load.toFixed(2)}`,
      );
    }
  }

  const spread = (values: number[], digits: number): string => {
    const sorted = [...values].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const low = sorted[0] ?? 0;
    const high = sorted[sorted.length - 1] ?? 0;
    return `${median.toFixed(digits)} (${low.toFixed(digits)} to ${high.toFixed(digits)})`;
  };
  console.log("\n| Case | Throughput, MB/s | CPU, s/GiB | CPU, % of a core | Peak resident memory, MiB |");
  console.log("|---|---|---|---|---|");
  for (const [name, measures] of results) {
    console.log(
      `| ${name} | ${spread(
        measures.map((m) => size / 1e6 / m.seconds),
        0,
      )} | ${spread(
        measures.map((m) => m.cpuSeconds / sizeGib),
        2,
      )} | ${spread(
        measures.map((m) => (100 * m.cpuSeconds) / m.seconds),
        0,
      )} | ${spread(
        measures.map((m) => m.maxResidentBytes / 1024 ** 2),
        0,
      )} |`,
    );
  }
  console.log("\nMedian, then lowest to highest. MB: 10^6 bytes; GiB and MiB: powers of 1024.");
} finally {
  await rm(folder, { recursive: true, force: true });
}
