// The guides of the project's website the screens link to, in the language of the interface, and the notes of a
// version on its repository. Both addresses come from the one place that names them (apps/site/.vitepress/site.ts,
// docs/adr/0051), through the build.
import { isLocale, type Locale } from "./i18n/locales.js";

/** The folder of each language on the site: English at the root, the others under their code. */
const FOLDERS: Record<Locale, string> = { en: "", fr: "fr/", es: "es/" };

function guide(locale: string, name: string): string {
  const folder = isLocale(locale) ? FOLDERS[locale] : "";
  return `${__PITRUS_SITE_URL__}/${folder}guides/${name}`;
}

/** The guide of the platform's releases Pitrus supports. */
export function releasesGuide(locale: string): string {
  return guide(locale, "dokploy-versions");
}

/** The guide that recovers Pitrus itself, and goes back to a former version. */
export function recoveryGuide(locale: string): string {
  return guide(locale, "recover-the-tool");
}

/** What a version of Pitrus changes, and what it asks to do before it is installed. */
export function versionNotes(version: string): string {
  return `${__PITRUS_REPOSITORY_URL__}/releases/tag/v${version}`;
}
