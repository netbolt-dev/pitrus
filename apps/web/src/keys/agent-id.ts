// The identifier of a new agent (docs/adr/0027), made in the browser that installs it: its folder in the repository,
// and the owner in the name of its service on the platform, `pitrus-agent-<identifier>` (docs/adr/0005). Ten letters and
// digits, without a word of its own: the name of the service already says `agent`. The agents installed with an
// identifier of the form `agent-…` keep it, and the name of their service with it, as the registry recorded it.

import { randomBytes } from "./encoding.js";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** A new agent identifier: ten lower-case letters or digits, 50 random bits. */
export function newAgentId(): string {
  return [...randomBytes(10)].map((byte) => ALPHABET[byte % 32]).join("");
}
