// The colour a phone's browser gives its bar around the page. The site's head names one for each appearance of the
// system (config.ts), and a visitor who picks the other one in the bar's switch would keep the system's. A first
// `theme-color` without a media, which the browser takes before the others, follows the appearance the page shows.
// VitePress leaves it be: it only replaces the head's elements of its own.
import { useData } from "vitepress";
import { onMounted, watch } from "vue";

export const CHOSEN_THEME_COLOR = "theme-color-chosen";

export function useThemeColor(): void {
  const { isDark } = useData();
  onMounted(() => {
    const light = document.querySelector<HTMLMetaElement>("meta#theme-color-light")?.content;
    const dark = document.querySelector<HTMLMetaElement>("meta#theme-color-dark")?.content;
    const first = document.querySelector('meta[name="theme-color"]');
    if (light === undefined || dark === undefined || first === null) return;
    const meta = document.getElementById(CHOSEN_THEME_COLOR) ?? document.createElement("meta");
    meta.id = CHOSEN_THEME_COLOR;
    meta.setAttribute("name", "theme-color");
    if (meta !== first) first.before(meta);
    watch(
      isDark,
      (value) => {
        meta.setAttribute("content", value ? dark : light);
      },
      { immediate: true },
    );
  });
}
