<script setup lang="ts">
// The page of an address that leads nowhere: what happened, a link to the home page of the address's language, and a
// link to the home page of each other published language. The build renders it in English into 404.html for whoever
// reads without JavaScript (config.ts); in the browser it speaks the language of the address. Its root is the page's
// <main>: VitePress's layout around it has none.
import { computed } from "vue";

import { LANGUAGES, PUBLISHED_LANGUAGES } from "../../site.ts";
import { useLanguage, useLocalePath, useTexts } from "../texts.ts";

const t = useTexts();
const at = useLocalePath();
const language = useLanguage();

const others = computed(() =>
  LANGUAGES.filter((other) => PUBLISHED_LANGUAGES.includes(other.code) && other.code !== language.value).map(
    (other) => ({ ...other, home: other.code === "en" ? "/" : `/${other.code}/` }),
  ),
);
</script>

<template>
  <main class="NotFound site-not-found">
    <p class="code">404</p>
    <h1 class="title">{{ t.theme.notFoundTitle }}</h1>
    <p class="quote">{{ t.theme.notFoundQuote }}</p>
    <a class="home" :href="at('')" :aria-label="t.theme.notFoundLinkLabel">{{ t.theme.notFoundLinkText }}</a>
    <nav v-if="others.length > 0" class="languages" :aria-label="t.theme.changeLanguage">
      <a v-for="other in others" :key="other.code" :href="other.home" :hreflang="other.lang" :lang="other.lang">{{
        other.label
      }}</a>
    </nav>
  </main>
</template>

<style scoped>
/* Its bottom and the footer's margin (96 px) make the space under it. */
.site-not-found {
  max-width: 480px;
  margin: 0 auto;
  padding: 64px 24px 48px;
  text-align: center;
}

@media (min-width: 768px) {
  .site-not-found {
    padding: 96px 32px 80px;
  }
}

.code {
  margin: 0;
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 14px;
  line-height: 22px;
}

.title {
  margin: 8px 0 0;
  color: var(--text);
  font-size: 28px;
  font-weight: 600;
  line-height: 36px;
}

.quote {
  margin: 16px 0 0;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 16px;
  line-height: 26px;
  text-wrap: pretty;
}

.home {
  display: inline-block;
  margin-top: 24px;
  padding: 6px 16px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  color: var(--text);
  font-size: 14px;
  font-weight: 500;
  line-height: 22px;
  text-decoration: none;
}

.home:hover {
  border-color: var(--accent);
  color: var(--accent-text);
}

.languages {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 20px;
  margin-top: 32px;
  font-size: 14px;
  line-height: 22px;
}

.languages a {
  color: var(--muted);
  text-decoration: none;
}

.languages a:hover {
  color: var(--accent-text);
  text-decoration: underline;
}
</style>
