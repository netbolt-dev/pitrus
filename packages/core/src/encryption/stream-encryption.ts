import type { KeyPair, PrivateKey, PublicKey } from "./keys.js";

/**
 * Public-key encryption of byte streams of any size, in the age format (https://age-encryption.org/v1), with hybrid
 * post-quantum keys. Backups and log segments go through it before they leave the agent, and come back through it
 * when they are restored.
 *
 * Streams are web streams, which Node.js and browsers share: in Node.js, `Readable.toWeb` and `Readable.fromWeb`
 * convert them, and any other stream is refused with a TypeError. Memory stays bounded whatever the size of the
 * stream, as long as the consumer reads it: data is encrypted and decrypted in chunks of 64 KiB, and the streams
 * apply backpressure. Cancelling the resulting stream cancels the stream it reads, so that its source can stop.
 *
 * No error quotes a key or the content of a stream; the errors of the source of a stream pass through as they are.
 */
export interface StreamEncryption {
  /** Creates a new hybrid key pair. */
  generateKeyPair(): Promise<KeyPair>;

  /**
   * Encrypts a stream so that any one of the private keys of the recipients decrypts it.
   *
   * @returns The encrypted stream, once its header is written. It fails if the plaintext stream fails.
   */
  encrypt(plaintext: ReadableStream<Uint8Array>, recipients: readonly PublicKey[]): Promise<ReadableStream<Uint8Array>>;

  /**
   * Decrypts a stream with the first of the private keys that it was encrypted for.
   *
   * The decrypted stream gives each chunk once that chunk is authenticated, before the end of the stream is: a
   * truncated or altered stream fails when the damage is reached, after the chunks that came before it. Treat what
   * it gave as untrusted until it ends without an error.
   *
   * @returns The decrypted stream, once the header is read and checked. The header is read up to 16 KiB at most.
   * @throws If none of the keys opens the header, or the header is malformed or too long.
   */
  decrypt(
    ciphertext: ReadableStream<Uint8Array>,
    privateKeys: readonly PrivateKey[],
  ): Promise<ReadableStream<Uint8Array>>;
}
