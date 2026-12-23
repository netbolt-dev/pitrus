// What components of the kit expose to a screen through a template ref. ESLint reads a .vue import through the
// declaration of env.d.ts, which gives no type to what a component exposes: these interfaces do.

/** A field whose value a screen reads when it sends the form, then empties: UiTextField, UiSecretField. */
export interface FieldApi {
  read(): string;
  clear(): void;
  focus(): void;
}

/** UiFileDrop: the text of the file received, and the field emptied. */
export interface FileDropApi {
  /** The text of the file received, or undefined when none was. */
  read(): Promise<string | undefined>;
  clear(): void;
}
