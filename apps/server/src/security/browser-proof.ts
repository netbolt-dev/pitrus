import { createHash, createPublicKey, verify } from "node:crypto";

import { Inject, Injectable, type RawBodyRequest, SetMetadata } from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";

import { CLOCK, type Clock } from "../clock.js";
import { hashToken, newToken } from "../tokens.js";
import { ApiError } from "./api-error.js";

/** How long a challenge for one signed request stays usable: the browser signs at once. */
export const BROWSER_CHALLENGE_LIFETIME = 60 * 1000;

/** The challenges one session may hold at once: past it, the oldest is dropped. */
const CHALLENGES_PER_SESSION = 32;

/** The header that carries the challenge and its signature, separated by a dot. */
export const BROWSER_PROOF_HEADER = "pitrus-browser-proof";

/** The public key of a browser: an uncompressed point of P-256, base64url. */
export const browserKey = z
  .string()
  .length(87)
  .regex(/^[A-Za-z0-9_-]+$/u)
  .refine((text) => publicKeyOf(text) !== undefined, { error: "not a public key" });

function publicKeyOf(text: string) {
  const point = Buffer.from(text, "base64url");
  if (point.length !== 65 || point[0] !== 4) return undefined;
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: point.subarray(1, 33).toString("base64url"),
    y: point.subarray(33).toString("base64url"),
  };
  try {
    return createPublicKey({ key: jwk, format: "jwk" });
  } catch {
    return undefined;
  }
}

/** What a browser signs for one request: the challenge of the server, and the request itself, its body included. */
export function browserProofMessage(request: {
  readonly challenge: string;
  readonly method: string;
  /** The path as the browser asks for it, its query included. */
  readonly path: string;
  readonly body: Uint8Array;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      "pitrus browser proof v1",
      request.challenge,
      request.method,
      request.path,
      createHash("sha256").update(request.body).digest("hex"),
    ].join("\n"),
  );
}

interface Pending {
  readonly sessionHash: string;
  readonly expiresAt: number;
}

/**
 * The proofs of the browsers that remember the keys (docs/adr/0054). Such a browser made a signing key it cannot
 * export, and its session is bound to it: every request that writes carries a signature of it, on a challenge used
 * once. A session cookie copied to another computer therefore changes nothing. Kept in memory: after a restart, the
 * browser asks for another challenge.
 */
@Injectable()
export class BrowserProofs {
  readonly #pending = new Map<string, Pending>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** A challenge for one request of the session. */
  challenge(sessionToken: string): string {
    const now = this.clock.now().getTime();
    const sessionHash = hashToken(sessionToken);
    const own: string[] = [];
    for (const [hash, pending] of this.#pending) {
      if (pending.expiresAt <= now) this.#pending.delete(hash);
      else if (pending.sessionHash === sessionHash) own.push(hash);
    }
    for (const hash of own.slice(0, Math.max(0, own.length - CHALLENGES_PER_SESSION + 1))) this.#pending.delete(hash);
    const challenge = newToken();
    this.#pending.set(hashToken(challenge), { sessionHash, expiresAt: now + BROWSER_CHALLENGE_LIFETIME });
    return challenge;
  }

  /**
   * Checks that the browser bound to the session signed this very request.
   *
   * @throws {ApiError} `browser_proof_required` without a proof, or with one that is unknown, used, expired, of another
   *   session, of another request or of another key.
   */
  check(request: Request, sessionToken: string, key: string): void {
    const header = request.headers[BROWSER_PROOF_HEADER];
    const [challenge = "", signature = "", ...rest] = typeof header === "string" ? header.split(".") : [];
    const pending = this.#pending.get(hashToken(challenge));
    this.#pending.delete(hashToken(challenge));
    const publicKey = publicKeyOf(key);
    if (
      rest.length > 0 ||
      pending === undefined ||
      publicKey === undefined ||
      pending.expiresAt <= this.clock.now().getTime() ||
      pending.sessionHash !== hashToken(sessionToken) ||
      !verify(
        "sha256",
        browserProofMessage({
          challenge,
          method: request.method,
          path: request.originalUrl,
          body: (request as RawBodyRequest<Request>).rawBody ?? new Uint8Array(),
        }),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      )
    ) {
      throw new ApiError("browser_proof_required");
    }
  }
}

export const BROWSER_PROOF_RULE = "pitrus:browser-proof-rule";

/**
 * The route writes, and a session bound to a browser may call it without that browser's signature, for the reason
 * given: a passkey answers it instead, or it only takes away. Every other route that writes needs the signature.
 */
export function WithoutBrowserProof(reason: string) {
  return SetMetadata(BROWSER_PROOF_RULE, reason);
}
