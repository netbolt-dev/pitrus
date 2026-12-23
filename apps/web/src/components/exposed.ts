// What components expose to their parent through a template ref. ESLint reads a .vue import through the declaration
// of env.d.ts, which gives no type to what a component exposes: these interfaces do.

/** PassphraseFields.vue: the passphrase typed twice, checked, and the inputs emptied. */
export interface PassphraseFieldsApi {
  read(): string;
  clear(): void;
}

/** MasterKeyInput.vue: the text of the file chosen or pasted, and the inputs emptied. */
export interface MasterKeyInputApi {
  read(): Promise<string>;
  clear(): void;
}
