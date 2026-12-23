// Measures the encryption of the agent on a server, in the agent's image (docs/adr/0019-agent-image.md): the
// library alone, as the agent runs it, on streams read from a pipe. Run by a job on the test Dokploy
// (`pnpm --filter @pitrus/live bench:agent`), or by hand in the image:
//   node bench/linux.ts [GiB per stream] [runs] [heaps]
// The heaps are limits of Node.js's old space in MiB, or `default`: `default,64,16` unless given. For each heap and
// each case, it starts a child that measures one case and prints one line of JSON:
// throughput, CPU, peak resident memory, and the delay of the child's event loop while it encrypts or decrypts.
//   node bench/linux.ts case encrypt <streams> <bytes per stream> <public key>
//   node bench/linux.ts case decrypt 1 <bytes> <file of the private key>    (reads the encrypted stream on stdin)
//   node bench/linux.ts pipe-encrypt <public key>                          (stdin to stdout, for the decrypt case)
// No key is ever printed: the private key goes through a file of the child's temporary folder, deleted after.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, cpus, loadavg, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";

import { ageStreamEncryption, parsePublicKey, PrivateKey } from "@pitrus/core";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const SELF = fileURLToPath(import.meta.url);
/**
 * How often the event loop is sampled. The histogram holds the time between two samples, this interval included: the
 * lag reported is what the loop adds to it, the time a timer of the agent would wait late.
 */
const LOOP_RESOLUTION_MS = 10;
const lag = (nanoseconds: number): number => round(Math.max(0, nanoseconds / 1e6 - LOOP_RESOLUTION_MS), 1);

/** What one case measured. */
interface CaseResult {
  readonly kind: "encrypt" | "decrypt";
  readonly streams: number;
  readonly bytesPerStream: number;
  readonly seconds: number;
  /** Plaintext of every stream, 10^6 bytes per second. */
  readonly megabytesPerSecond: number;
  readonly cpuSecondsPerGib: number;
  /** CPU time over elapsed time: 1 is one core. */
  readonly cores: number;
  readonly peakResidentMib: number;
  /** How late the event loop ran a timer, beyond the sampling interval: median, 99th percentile, worst. */
  readonly loopLagP50Ms: number;
  readonly loopLagP99Ms: number;
  readonly loopLagMaxMs: number;
  readonly heapLimitMib: number;
}

/** Counts the bytes of a stream, keeping none. */
function counter(): { sink: WritableStream<Uint8Array>; bytes: () => number } {
  let total = 0;
  return {
    sink: new WritableStream<Uint8Array>({
      write(chunk) {
        total += chunk.byteLength;
      },
    }),
    bytes: () => total,
  };
}

/** A stream of `bytes` zero bytes, read from a pipe as the agent reads a backup tool's output. */
function zeros(bytes: number): ReadableStream<Uint8Array> {
  const child = spawn("head", ["-c", String(bytes), "/dev/zero"], { stdio: ["ignore", "pipe", "inherit"] });
  return Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
}

/** Runs one case in this process, with the event loop watched, and prints its result. */
async function measureCase(kind: string, streams: number, bytes: number, key: string): Promise<void> {
  if (kind !== "encrypt" && kind !== "decrypt") throw new Error("A case is encrypt or decrypt.");
  const inputs =
    kind === "encrypt"
      ? await Promise.all(
          Array.from({ length: streams }, () => ageStreamEncryption.encrypt(zeros(bytes), [parsePublicKey(key)])),
        )
      : [
          await ageStreamEncryption.decrypt(Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>, [
            PrivateKey.parse((await readFile(key, "utf8")).trim()),
          ]),
        ];
  const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  let peak = process.memoryUsage.rss();
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage.rss());
  }, 100);
  const cpuBefore = process.cpuUsage();
  const started = performance.now();
  loop.enable();
  const counters = inputs.map(() => counter());
  await Promise.all(inputs.map((input, index) => input.pipeTo(counters[index]?.sink ?? counter().sink)));
  loop.disable();
  const seconds = (performance.now() - started) / 1000;
  const cpu = process.cpuUsage(cpuBefore);
  clearInterval(sampler);
  const plaintext = kind === "encrypt" ? bytes * streams : counters.reduce((sum, item) => sum + item.bytes(), 0);
  if (kind === "decrypt" && plaintext !== bytes) throw new Error("The decrypted stream does not have its size.");
  const cpuSeconds = (cpu.user + cpu.system) / 1e6;
  const result: CaseResult = {
    kind,
    streams,
    bytesPerStream: bytes,
    seconds: round(seconds, 2),
    megabytesPerSecond: round(plaintext / seconds / 1e6, 0),
    cpuSecondsPerGib: round(cpuSeconds / (plaintext / GIB), 2),
    cores: round(cpuSeconds / seconds, 2),
    peakResidentMib: round(Math.max(peak, process.resourceUsage().maxRSS * 1024) / MIB, 0),
    loopLagP50Ms: lag(loop.percentile(50)),
    loopLagP99Ms: lag(loop.percentile(99)),
    loopLagMaxMs: lag(loop.max),
    heapLimitMib: round(getHeapStatistics().heap_size_limit / MIB, 0),
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

/** Encrypts stdin to stdout: the upstream of the decrypt case, in a process of its own. */
async function pipeEncrypt(key: string): Promise<void> {
  const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
  const output = await ageStreamEncryption.encrypt(input, [parsePublicKey(key)]);
  await output.pipeTo(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Runs a shell pipeline whose last command prints a case's result. */
function runPipeline(pipeline: string): Promise<CaseResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", `set -o pipefail 2>/dev/null; ${pipeline}`], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const line = output.trim().split("\n").at(-1) ?? "";
      if (code !== 0 || line.length === 0) {
        reject(new Error(`A case failed with code ${String(code)}.`));
      } else {
        resolve(JSON.parse(line) as CaseResult);
      }
    });
  });
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

/** Measures every case under every heap, a few runs each, and prints a table of medians (lowest–highest). */
async function benchmark(sizeGib: number, runs: number, heapLimits: readonly string[]): Promise<void> {
  const bytes = Math.round(sizeGib * GIB);
  const folder = await mkdtemp(join(tmpdir(), "pitrus-bench-"));
  try {
    const { publicKey, privateKey } = await ageStreamEncryption.generateKeyPair();
    const identity = join(folder, "identity.txt");
    await writeFile(identity, `${privateKey.reveal()}\n`, { mode: 0o600 });
    const node = `'${process.execPath}'`;
    const self = `'${SELF}'`;
    const key = String(publicKey);
    const heaps = heapLimits.map((limit) =>
      limit === "default"
        ? { name: "default", option: "" }
        : { name: `${limit} MiB`, option: `--max-old-space-size=${limit}` },
    );
    const cases = [
      {
        name: "encrypt, 1 stream",
        pipeline: (heap: string) => `${node} ${heap} ${self} case encrypt 1 ${String(bytes)} ${key}`,
      },
      {
        name: "decrypt, 1 stream",
        pipeline: (heap: string) =>
          `head -c ${String(bytes)} /dev/zero | ${node} ${self} pipe-encrypt ${key} | ` +
          `${node} ${heap} ${self} case decrypt 1 ${String(bytes)} '${identity}'`,
      },
      {
        name: "encrypt, 2 streams",
        pipeline: (heap: string) => `${node} ${heap} ${self} case encrypt 2 ${String(bytes)} ${key}`,
      },
      {
        name: "encrypt, 5 streams",
        pipeline: (heap: string) => `${node} ${heap} ${self} case encrypt 5 ${String(bytes)} ${key}`,
      },
    ];
    const cpu = cpus()[0];
    console.log(
      `# Encryption by the library in the agent's image, ${String(sizeGib)} GiB per stream, ${String(runs)} runs`,
    );
    console.log(
      `Machine: ${process.arch}, ${String(availableParallelism())} cores (${cpu?.model ?? "unknown"}), ` +
        `${String(Math.round(totalmem() / GIB))} GiB, Linux ${release()}; Node.js ${process.version}; ` +
        `revision ${process.env.PITRUS_REVISION ?? "unknown"}; load ${loadavg()
          .map((value) => value.toFixed(2))
          .join(" ")}`,
    );
    const results = new Map<string, CaseResult[]>();
    for (let run = 0; run < runs; run += 1) {
      for (const heap of heaps) {
        for (const item of cases) {
          const result = await runPipeline(item.pipeline(heap.option));
          console.log(`result ${JSON.stringify({ run: run + 1, heap: heap.name, case: item.name, ...result })}`);
          const id = `${heap.name}|${item.name}`;
          results.set(id, [...(results.get(id) ?? []), result]);
        }
      }
    }
    const span = (values: readonly number[]): string =>
      `${String(median(values))} (${String(Math.min(...values))}–${String(Math.max(...values))})`;
    console.log("\n| Heap | Case | MB/s | CPU s/GiB | Cores | Peak RSS MiB | Loop lag p50 ms | p99 ms | max ms |");
    console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const [id, items] of results) {
      const [heap, name] = id.split("|");
      const column = (pick: (result: CaseResult) => number): string => span(items.map(pick));
      console.log(
        `| ${heap ?? ""} | ${name ?? ""} | ${column((r) => r.megabytesPerSecond)} | ${column((r) => r.cpuSecondsPerGib)} | ` +
          `${column((r) => r.cores)} | ${column((r) => r.peakResidentMib)} | ${column((r) => r.loopLagP50Ms)} | ` +
          `${column((r) => r.loopLagP99Ms)} | ${column((r) => r.loopLagMaxMs)} |`,
      );
    }
    console.log(
      `load after: ${loadavg()
        .map((value) => value.toFixed(2))
        .join(" ")}`,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "case") {
  const [kind = "", streams = "1", bytes = "0", key = ""] = rest;
  await measureCase(kind, Number(streams), Number(bytes), key);
} else if (mode === "pipe-encrypt") {
  await pipeEncrypt(rest[0] ?? "");
} else {
  const sizeGib = Number(mode ?? 2);
  const runs = Number(rest[0] ?? 3);
  const heapLimits = (rest[1] ?? "default,64,16").split(",");
  if (
    !(sizeGib > 0) ||
    !Number.isInteger(runs) ||
    runs < 1 ||
    !heapLimits.every((limit) => limit === "default" || /^\d+$/u.test(limit))
  ) {
    throw new Error("Usage: node bench/linux.ts [GiB per stream] [runs] [heaps, such as default,64,16]");
  }
  await benchmark(sizeGib, runs, heapLimits);
}
