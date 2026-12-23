// The theme of the interface, dark or light. It follows the system until the person picks one on this device; the
// choice sets data-theme on <html>, which selects the set of custom properties of src/style.css.
import { readonly, ref } from "vue";

export const THEMES = ["dark", "light"] as const;
export type Theme = (typeof THEMES)[number];

const STORAGE_KEY = "pitrus.theme";
const LIGHT = "(prefers-color-scheme: light)";

function isTheme(value: string | null): value is Theme {
  return THEMES.some((theme) => theme === value);
}

const stored = localStorage.getItem(STORAGE_KEY);
const current = ref<Theme>(isTheme(stored) ? stored : matchMedia(LIGHT).matches ? "light" : "dark");

if (isTheme(stored)) {
  document.documentElement.dataset.theme = stored;
} else {
  matchMedia(LIGHT).addEventListener("change", (event) => {
    if (document.documentElement.dataset.theme === undefined) {
      current.value = event.matches ? "light" : "dark";
    }
  });
}

/** The theme shown now. */
export const theme = readonly(current);

/** Shows a theme, and keeps the choice on this device. */
export function setTheme(next: Theme): void {
  current.value = next;
  localStorage.setItem(STORAGE_KEY, next);
  document.documentElement.dataset.theme = next;
}
