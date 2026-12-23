// The pieces of a translated text with components in it (UiText): the translation is asked with each placeholder that a
// component fills replaced by its name between two marks, then cut at the marks.

/** A piece of a text: words, or the place of a placeholder that a component fills. */
export type TextPart = { text: string } | { slot: string };

/** Around the name of a placeholder filled by a component: a character no translation holds. */
export const MARK = "\u0000";

/** Cuts a translated text at the placeholders that MARK surrounds; between two marks, the name of a slot. */
export function splitParts(text: string): TextPart[] {
  return text
    .split(MARK)
    .map((piece, index): TextPart => (index % 2 === 1 ? { slot: piece } : { text: piece }))
    .filter((part) => !("text" in part) || part.text !== "");
}
