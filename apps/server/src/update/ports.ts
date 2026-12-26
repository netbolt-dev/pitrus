import { hostname } from "node:os";

import type { OutboundRule } from "@pitrus/core";

import { latestRelease, type Release } from "./releases.js";

/** What an update of Pitrus reaches outside of the server (docs/adr/0058). Tests give fakes. */
export interface UpdatePorts {
  /** The newest version anyone can install, or `undefined` if there is none. */
  latest(rule: OutboundRule): Promise<Release | undefined>;
  /** The container this process runs in: its host's name, which Docker gives it after the container's identifier. */
  readonly container: string;
}

export const UPDATE_PORTS = Symbol("UPDATE_PORTS");

export function productionUpdatePorts(): UpdatePorts {
  return { latest: (rule) => latestRelease(rule), container: hostname() };
}
