// The part of a label that matches what was typed in a searchable list, so that it stands out.

export interface Match {
  before: string;
  match: string;
  after: string;
}

/** The characters of a text as a reader sees them: a letter and its accents are one. */
function graphemes(text: string, locale: string): string[] {
  return Array.from(new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(text), (part) => part.segment);
}

/** Folds case and accents, keeping one code unit for each character of the text, so that indexes match. */
function fold(characters: string[], locale: string): string {
  return characters.map((character) => character.normalize("NFD").charAt(0).toLocaleLowerCase(locale)).join("");
}

/**
 * The first place where the query appears in the label, ignoring case and accents; undefined when it does not.
 * An empty query matches every label, with nothing highlighted.
 */
export function findMatch(label: string, query: string, locale = "en"): Match | undefined {
  const wanted = query.trim();
  if (wanted === "") {
    return { before: label, match: "", after: "" };
  }
  const characters = graphemes(label, locale);
  const typed = graphemes(wanted, locale);
  const index = fold(characters, locale).indexOf(fold(typed, locale));
  if (index === -1) {
    return undefined;
  }
  const length = typed.length;
  return {
    before: characters.slice(0, index).join(""),
    match: characters.slice(index, index + length).join(""),
    after: characters.slice(index + length).join(""),
  };
}
