import { createI18n, useI18n } from "vue-i18n";

import { en } from "./en.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import type { MessageKey, Messages } from "./messages.js";
import { chooseLocale, LOCALES, type Locale } from "./locales.js";
import { MARK, splitParts, type TextPart } from "./parts.js";

export { LOCALES, type Locale } from "./locales.js";
export type { MessageKey } from "./messages.js";
export type { TextPart } from "./parts.js";

const STORAGE_KEY = "pitrus.locale";

const messages: Record<Locale, Messages> = { en, fr, es };

export const i18n = createI18n({
  legacy: false,
  globalInjection: false,
  locale: chooseLocale(localStorage.getItem(STORAGE_KEY), navigator.languages),
  fallbackLocale: "en",
  messages,
  missingWarn: false,
  fallbackWarn: false,
});

function applyLocale(locale: Locale): void {
  document.documentElement.lang = locale;
}
applyLocale(i18n.global.locale.value);

export function setLocale(locale: Locale): void {
  i18n.global.locale.value = locale;
  localStorage.setItem(STORAGE_KEY, locale);
  applyLocale(locale);
}

/**
 * The texts of the interface, by a key the type checker knows: a key missing from en.ts fails the build, and every
 * other language has every key of en.ts. Use this rather than useI18n or $t.
 */
export function useTexts() {
  const { t, locale } = useI18n({ useScope: "global" });
  const dateTime = (iso: string): string =>
    new Intl.DateTimeFormat(locale.value, { dateStyle: "long", timeStyle: "medium", hourCycle: "h23" }).format(
      new Date(iso),
    );
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(locale.value, { dateStyle: "long" }).format(new Date(iso));
  return {
    t: (key: MessageKey, values?: Record<string, string | number>): string =>
      values === undefined ? t(key) : t(key, values),
    locale,
    dateTime,
    date,
    /** A server by its name, or the platform's own server, which the platform shows without one (empty or null). */
    server: (name: string | null): string => (name === null || name === "" ? t("app.platformServer") : name),
    /** A text cut at the placeholders that components fill, named by `slots` (UiText). */
    parts: (key: MessageKey, slots: string[], values: Record<string, string | number> = {}): TextPart[] =>
      splitParts(t(key, { ...values, ...Object.fromEntries(slots.map((slot) => [slot, `${MARK}${slot}${MARK}`])) })),
  };
}

/**
 * Texts that stay out of the bundle of the interface, such as those of the gallery of the kit (src/gallery), served
 * in development only: their module adds them under a key of their own, then reads them through useScopedTexts.
 */
export function addTexts(scope: string, texts: Record<Locale, Record<string, unknown>>): void {
  for (const locale of LOCALES) {
    i18n.global.mergeLocaleMessage(locale, { [scope]: texts[locale] });
  }
}

/** The texts added by addTexts under a scope; their module gives the type of their keys. */
export function useScopedTexts(scope: string) {
  const { t } = useI18n({ useScope: "global" });
  return (key: string, values?: Record<string, string | number>): string =>
    values === undefined ? t(`${scope}.${key}`) : t(`${scope}.${key}`, values);
}
