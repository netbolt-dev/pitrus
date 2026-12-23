<script setup lang="ts">
// The gallery of the kit, served in development only (src/router.ts): a page per component, with its rule of use,
// the patterns it follows and its states, in the theme and the language chosen at the top.
import { computed } from "vue";
import { useRoute } from "vue-router";

import { type Locale, LOCALES, setLocale, useTexts } from "../i18n/index.js";
import { type ChoiceOption, UiSelect, UiThemeToggle } from "../kit/index.js";
import DemoActions from "./DemoActions.vue";
import DemoChoices from "./DemoChoices.vue";
import DemoData from "./DemoData.vue";
import DemoDates from "./DemoDates.vue";
import DemoFeedback from "./DemoFeedback.vue";
import { GROUPS, PAGES } from "./pages.js";
import { useGalleryTexts } from "./texts.js";

const route = useRoute();
const { t } = useGalleryTexts();
const interfaceTexts = useTexts();

const page = computed(() => PAGES.find((candidate) => candidate.id === route.params.page) ?? PAGES[0]);
const patterns = computed(() => page.value.patterns.join(", "));
const pagesOf = (group: (typeof GROUPS)[number]) => PAGES.filter((candidate) => candidate.group === group);
const DEMOS = {
  actions: DemoActions,
  choices: DemoChoices,
  dates: DemoDates,
  feedback: DemoFeedback,
  data: DemoData,
} as const;

const languages = computed<ChoiceOption[]>(() =>
  LOCALES.map((locale) => ({ value: locale, label: interfaceTexts.t(`language.${locale}`), lang: locale })),
);
const language = computed({
  get: () => interfaceTexts.locale.value,
  set: (value: string | undefined) => {
    const locale = LOCALES.find((candidate) => candidate === value);
    if (locale !== undefined) {
      setLocale(locale satisfies Locale);
    }
  },
});
</script>

<template>
  <div class="gallery">
    <nav class="gallery__nav" :aria-label="t('navLabel')">
      <p class="gallery__brand">{{ t("title") }}</p>
      <div v-for="group in GROUPS" :key="group" class="gallery__group">
        <h2 class="gallery__group-title">{{ t(`groups.${group}`) }}</h2>
        <ul>
          <li v-for="item in pagesOf(group)" :key="item.id">
            <RouterLink
              class="gallery__link"
              :to="{ name: 'gallery', params: { page: item.id } }"
              :aria-current="item.id === page.id ? 'page' : undefined"
            >
              {{ t(`pages.${item.id}.title`) }}
            </RouterLink>
          </li>
        </ul>
      </div>
    </nav>
    <div class="gallery__body">
      <header class="gallery__top">
        <span class="subtle small">{{ t("intro") }}</span>
        <div class="gallery__tools">
          <UiSelect v-model="language" :label="t('language')" :options="languages" hide-label size="sm" />
          <UiThemeToggle />
        </div>
      </header>
      <main id="content" class="gallery__main">
        <h1>{{ t(`pages.${page.id}.title`) }}</h1>
        <p class="mono subtle">{{ page.component }}</p>
        <section class="gallery__rule" aria-labelledby="gallery-rule">
          <h2 id="gallery-rule">{{ t("rule") }}</h2>
          <p>{{ t(`pages.${page.id}.rule`) }}</p>
          <dl class="small">
            <dt class="subtle">{{ t("patterns") }}</dt>
            <dd>{{ patterns }}</dd>
          </dl>
        </section>
        <section class="gallery__examples" aria-labelledby="gallery-examples">
          <h2 id="gallery-examples">{{ t("examples") }}</h2>
          <component :is="DEMOS[page.group]" :key="page.id" :page="page.id" />
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped>
.gallery {
  display: grid;
  grid-template-columns: 240px 1fr;
  min-height: 100vh;
}

.gallery__nav {
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
  padding: 20px 12px;
  border-right: 1px solid var(--line);
  background: var(--surface);
}

.gallery__brand {
  padding: 0 8px 16px;
  font-weight: 600;
}

.gallery__group + .gallery__group {
  margin-top: 16px;
}

.gallery__group-title {
  padding: 0 8px 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--subtle);
}

.gallery__group ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.gallery__link {
  display: block;
  padding: 5px 8px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--muted);
  text-decoration: none;
}

.gallery__link:hover {
  background: var(--hover);
  color: var(--text);
}

.gallery__link[aria-current="page"] {
  background: var(--raised);
  color: var(--text);
}

.gallery__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  height: 52px;
  padding: 0 40px;
  border-bottom: 1px solid var(--line);
}

.gallery__tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gallery__main {
  max-width: 1160px;
  padding: 32px 40px 64px;
}

.gallery__main h1 {
  font-size: 24px;
}

.gallery__rule,
.gallery__examples {
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--line);
}

.gallery__rule h2,
.gallery__examples h2 {
  margin-bottom: 8px;
  font-size: 14px;
}

.gallery__rule p {
  max-width: 72ch;
}

.gallery__rule dl {
  display: flex;
  gap: 8px;
  margin: 8px 0 0;
}

.gallery__rule dd {
  margin: 0;
}
</style>

<style>
/* The layout of the examples of every page. */
.demo {
  display: flex;
  flex-direction: column;
  gap: 24px;
  max-width: 720px;
}

.demo-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.demo-cards {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 420px;
}

.demo-phone {
  max-width: 375px;
  padding: 0 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
}

ul.demo-row {
  margin: 0;
  padding: 0;
  list-style: none;
}

.demo-legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.demo-legend__swatch {
  display: inline-block;
  flex: none;
  width: 10px;
  height: 10px;
  cursor: default;
}

.demo-drawer-link {
  display: flex;
  align-items: center;
  gap: 14px;
  height: 52px;
  padding: 0 12px;
  border-radius: 10px;
  color: var(--text);
  font-size: 17px;
  font-weight: 500;
  text-decoration: none;
}

.demo-drawer-link:hover {
  background: var(--hover);
}
</style>
