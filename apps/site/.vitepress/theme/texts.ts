// The texts of the language of the page shown, for the components of the theme.
import { useData } from "vitepress";
import { computed, type ComputedRef } from "vue";

import { textsOf } from "../i18n/index.ts";
import type { SiteTexts } from "../i18n/texts.ts";
import { LANGUAGES } from "../site.ts";

/** The code of the language of the page shown: "en" at the root. */
export function useLanguage(): ComputedRef<string> {
  const { localeIndex } = useData();
  return computed(() => (localeIndex.value === "root" ? "en" : localeIndex.value));
}

export function useTexts(): ComputedRef<SiteTexts> {
  const language = useLanguage();
  return computed(() => textsOf(language.value));
}

/** The path of a page in a language: "/guides/" in English, "/fr/guides/" in French. */
export function useLocalePath(): (path: string) => string {
  const language = useLanguage();
  return (path) => (language.value === "en" ? `/${path}` : `/${language.value}/${path}`);
}

/** The language codes the site knows, to tell a language folder from a page. */
export const LANGUAGE_CODES: readonly string[] = LANGUAGES.map((language) => language.code);
