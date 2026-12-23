// The guides of the project's website the screens link to, in the language of the interface. The address of the site
// comes from the one place that names it (apps/site/.vitepress/site.ts, docs/adr/0051), through the build.
import { isLocale, type Locale } from "./i18n/locales.js";

/** The folder of each language on the site: English at the root, the others under their code. */
const FOLDERS: Record<Locale, string> = { en: "", fr: "fr/", es: "es/" };

/** The guide of the platform's releases Pitrus supports. */
export function releasesGuide(locale: string): string {
  const folder = isLocale(locale) ? FOLDERS[locale] : "";
  return `${__PITRUS_SITE_URL__}/${folder}guides/dokploy-versions`;
}
