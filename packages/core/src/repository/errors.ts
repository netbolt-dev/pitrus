// What the reading and the verification of a repository refuse, by kind, so that a report or a caller can tell a
// missing object from a forged one (docs/adr/0008-repository-format.md).

/**
 * Why an object or a document of the repository is refused:
 * - `invalid-signature`: a signed document whose signature does not verify with the key it must be signed by, which
 *   includes a document signed by a key the certification key did not certify;
 * - `uncertified-agent`: an agent whose certificate does not verify with the certification key: none of its
 *   documents is trusted;
 * - `invalid-document`: a signed document that is malformed, of another type, for another place of the repository,
 *   or that breaks the rules of the index;
 * - `unsupported-format`: a document of a format version this version of Pitrus does not read;
 * - `unlisted-object`: an object that no verified index lists, never used;
 * - `missing-object`: an object that a verified index lists and the storage does not hold;
 * - `size-mismatch`, `digest-mismatch`: an object that differs from what its index records;
 * - `rolled-back`: a document older than one already seen, or than what the agent's state records;
 * - `missing-index`: a chain that the agent's state or an earlier verification knows, and whose index is gone;
 * - `unknown-chain-key`: an object encrypted with the key of a chain that has no verified index;
 * - `chain-key-mismatch`: a chain whose sealed private key does not open with the master key, or does not match the
 *   public key the chain records.
 */
export type RepositoryIssueKind =
  | "invalid-signature"
  | "uncertified-agent"
  | "invalid-document"
  | "unsupported-format"
  | "unlisted-object"
  | "missing-object"
  | "size-mismatch"
  | "digest-mismatch"
  | "rolled-back"
  | "missing-index"
  | "unknown-chain-key"
  | "chain-key-mismatch";

/**
 * A refusal of the repository: the kind, and the key of the object concerned. Its message names keys and fields,
 * never the content of an object nor a key.
 */
export class RepositoryError extends Error {
  constructor(
    readonly kind: RepositoryIssueKind,
    readonly key: string,
    message: string,
  ) {
    super(`${message} (${key})`);
    this.name = "RepositoryError";
  }
}
