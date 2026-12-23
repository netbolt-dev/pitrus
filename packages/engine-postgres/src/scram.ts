// The SCRAM-SHA-256 verifier of a password (RFC 5802, RFC 7677), as PostgreSQL stores it in pg_authid. The activation
// job sets the replication account's password with it, so that the password itself never reaches the database: not
// its logs (log_statement, log_min_error_statement), nor pg_stat_statements, which keeps utility statements as written.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import { Secret } from "@pitrus/core";

/** The iteration count PostgreSQL uses by default (`scram_iterations`). */
export const SCRAM_ITERATIONS = 4096;
const SALT_BYTES = 16;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/u;

/**
 * The verifier of a password, `SCRAM-SHA-256$<iterations>:<salt>$<stored key>:<server key>`, as a secret: it does
 * not reveal the password, but allows guessing it offline.
 *
 * PostgreSQL normalizes a password with SASLprep before deriving its keys; printable ASCII is left unchanged by it,
 * which is why only such passwords are accepted here.
 *
 * @throws If the password is empty or holds anything but printable ASCII characters.
 */
export function scramVerifier(password: Secret, salt: Uint8Array = randomBytes(SALT_BYTES)): Secret {
  const text = password.reveal();
  if (!PRINTABLE_ASCII.test(text)) {
    throw new Error("The replication password holds printable ASCII characters only.");
  }
  const salted = pbkdf2Sync(text, salt, SCRAM_ITERATIONS, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
  return Secret.of(
    `SCRAM-SHA-256$${String(SCRAM_ITERATIONS)}:${base64(salt)}$${base64(storedKey)}:${base64(serverKey)}`,
  );
}
