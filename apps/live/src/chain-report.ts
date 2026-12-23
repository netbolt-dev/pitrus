// What a trial prints of a database's chains when a check of its set-up fails: enough to tell why a chain started
// again (another lineage, a chain closed, a chain left without a backup) without the agent's own state.
import { type ChainIndex, chainStart } from "@pitrus/core";

/** One line per chain: its identifier, lineage, previous chain, backups, segments, and whether it is closed. */
export function describeChains(chains: readonly ChainIndex[]): string[] {
  return chains.map((chain) => {
    const backups = chain.backups.map((backup) => `${backup.kind} ${backup.times.start.toISOString()}`);
    const first = chain.segments[0]?.name;
    const last = chain.segments.at(-1)?.name;
    return [
      `chain ${chain.chain}`,
      `lineage ${chain.lineage}`,
      `after ${chain.previousChain ?? "none"}`,
      `backups [${backups.join(", ")}]`,
      `segments ${String(chain.segments.length)}${first === undefined ? "" : ` (${first} to ${last ?? first})`}`,
      `parts ${String(chain.parts)}, written ${chain.written.toISOString()}`,
      chain.closed ? "closed" : "open",
    ].join("; ");
  });
}

/**
 * The chains a full backup on the schedule started, every `everyMs`: each follows the chain before it, in the same
 * lineage, and started a schedule or more after that chain's full backup. A chain started again for any other reason,
 * a restart, log lost or a new lineage, is not one; none without a schedule.
 */
export function scheduledChains(chains: readonly ChainIndex[], everyMs: number | undefined): ChainIndex[] {
  if (everyMs === undefined) return [];
  return chains.filter((chain) => {
    const previous = chains.find((item) => item.chain === chain.previousChain);
    const full = previous?.backups.find((backup) => backup.kind === "full");
    return (
      previous !== undefined &&
      full !== undefined &&
      previous.lineage === chain.lineage &&
      chainStart(chain) - full.times.start.getTime() >= everyMs
    );
  });
}
