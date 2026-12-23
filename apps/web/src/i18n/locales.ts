// The languages of the interface, apart from their texts, so that the choice of a language can be tested alone.

/**
 * The languages of the interface, by the tag the page declares: English, French and Spanish (docs/adr/0043). English is
 * the reference, and the language of last resort.
 */
export const LOCALES = ["en", "fr", "es"] as const;
export type Locale = (typeof LOCALES)[number];

export function isLocale(value: string | null): value is Locale {
  return LOCALES.some((locale) => locale === value);
}

/** The language a tag of the browser asks for, by its primary subtag: `es-MX` reads the Spanish. */
export function localeOf(tag: string): Locale | undefined {
  const base = (tag.split("-")[0] ?? "").toLowerCase();
  return LOCALES.find((locale) => (locale.split("-")[0] ?? "").toLowerCase() === base);
}

/** The language chosen on this device, or the first one of the browser that the interface speaks, or English. */
export function chooseLocale(stored: string | null, browser: readonly string[]): Locale {
  if (isLocale(stored)) {
    return stored;
  }
  for (const tag of browser) {
    const locale = localeOf(tag);
    if (locale !== undefined) {
      return locale;
    }
  }
  return "en";
}
