// The texts of each language of the site. A language whose file is missing here fails the type check.
import type { LanguageCode } from "../site.ts";
import { en } from "./en.ts";
import { es } from "./es.ts";
import { fr } from "./fr.ts";
import type { SiteTexts } from "./texts.ts";

export const TEXTS: Record<LanguageCode, SiteTexts> = { en, fr, es };

/** The texts of a language, English for a code that is not a language of the site. */
export function textsOf(code: string): SiteTexts {
  const texts: Partial<Record<string, SiteTexts>> = TEXTS;
  return texts[code] ?? TEXTS.en;
}

/** Replaces each {name} of a text with its value. */
export function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
}
