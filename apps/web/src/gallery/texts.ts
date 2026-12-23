// The texts of the gallery, added to those of the interface when the gallery loads, and read by a typed key.
import { addTexts, useScopedTexts } from "../i18n/index.js";
import type { Keys } from "../i18n/messages.js";
import { en } from "./en.js";
import { es } from "./es.js";
import { fr } from "./fr.js";

export type GalleryKey = Keys<typeof en>;

addTexts("gallery", { en, fr, es });

export function useGalleryTexts() {
  const text = useScopedTexts("gallery");
  return { t: (key: GalleryKey, values?: Record<string, string | number>): string => text(key, values) };
}
