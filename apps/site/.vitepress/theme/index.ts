// The theme of the site: VitePress's default theme without its fonts, in the colours of the interface (style.css),
// with the parts the site adds: the notice of a translated page, the buttons and facts of the home page, the page of
// an address that does not exist, the footer, the colour of a phone's browser bar, and the components the pages use.
import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme-without-fonts";
import { h } from "vue";

import BeforeRelease from "./components/BeforeRelease.vue";
import ComparisonTable from "./components/ComparisonTable.vue";
import HeroActions from "./components/HeroActions.vue";
import HeroFacts from "./components/HeroFacts.vue";
import HomeNumbers from "./components/HomeNumbers.vue";
import HowItWorks from "./components/HowItWorks.vue";
import InterfaceScreen from "./components/InterfaceScreen.vue";
import ReleaseNotes from "./components/ReleaseNotes.vue";
import RestoreCarousel from "./components/RestoreCarousel.vue";
import RestoreSteps from "./components/RestoreSteps.vue";
import SetupCompared from "./components/SetupCompared.vue";
import SiteFooter from "./components/SiteFooter.vue";
import SiteNotFound from "./components/SiteNotFound.vue";
import TranslationNotice from "./components/TranslationNotice.vue";
import WhyPitrus from "./components/WhyPitrus.vue";
import { useThemeColor } from "./theme-color.ts";
// The tokens of the interface first, then the theme that reads them.
import "virtual:pitrus-tokens.css";
import "./style.css";

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      "doc-before": () => h(TranslationNotice),
      "home-hero-before": () => h(TranslationNotice),
      "home-hero-actions-after": () => [h(HeroActions), h(HeroFacts)],
      "not-found": () => h(SiteNotFound),
      "layout-bottom": () => h(SiteFooter),
    }),
  setup() {
    useThemeColor();
  },
  enhanceApp({ app }) {
    app.component("HowItWorks", HowItWorks);
    app.component("ReleaseNotes", ReleaseNotes);
    app.component("InterfaceScreen", InterfaceScreen);
    app.component("RestoreSteps", RestoreSteps);
    app.component("RestoreCarousel", RestoreCarousel);
    app.component("SetupCompared", SetupCompared);
    app.component("ComparisonTable", ComparisonTable);
    app.component("HeroActions", HeroActions);
    app.component("WhyPitrus", WhyPitrus);
    app.component("HomeNumbers", HomeNumbers);
    app.component("BeforeRelease", BeforeRelease);
  },
} satisfies Theme;
