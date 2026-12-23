import { createHash, randomBytes, randomUUID } from "node:crypto";

/** A random token of 256 bits, base64url: sessions, ceremonies, invitations. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** What the database keeps of a token or a code. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newId(): string {
  return randomUUID();
}
