// The keys of the command palette's shortcut, as the keyboard of this device names them: the command key on a Mac,
// Ctrl elsewhere, whose name comes from the translations.
import { computed, type ComputedRef } from "vue";

import { useTexts } from "../i18n/index.js";

/** The keys that open the command palette, to show in UiKbd. */
export function useCommandKeys(): ComputedRef<string[]> {
  const { t } = useTexts();
  const mac = navigator.userAgent.includes("Mac");
  return computed(() => [mac ? "\u2318" : t("kit.ctrlKey"), "K"]);
}
