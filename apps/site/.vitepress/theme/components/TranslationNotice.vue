<script setup lang="ts">
// The notice at the top of every translated page: the English page is the reference, with a link to it.
import { useRoute } from "vitepress";
import { computed } from "vue";

import { useLanguage, useTexts } from "../texts.ts";

const language = useLanguage();
const t = useTexts();
const route = useRoute();

const english = computed(() => route.path.replace(new RegExp(`^/${language.value}(/|$)`, "u"), "/"));
const parts = computed(() => t.value.translation.notice.split("{link}"));
</script>

<template>
  <p v-if="language !== 'en'" class="translation-notice" data-testid="translation-notice">
    {{ parts[0] }}<a :href="english" hreflang="en">{{ t.translation.link }}</a
    >{{ parts[1] }}
  </p>
</template>

<style scoped>
.translation-notice {
  margin: 0 0 24px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--muted);
  font-size: 14px;
  line-height: 22px;
}

/* Its link drawn as the pages' own: the way to the reference. */
.translation-notice a {
  color: var(--accent-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.translation-notice a:hover {
  color: var(--accent-hover);
}

/* On the home page, within the gutters of its sections: 24 px, 48 px from 640 px, 64 px from 960 px. */
.VPHome .translation-notice {
  width: min(1152px, 100% - 48px);
  margin: 16px auto 0;
}

@media (min-width: 640px) {
  .VPHome .translation-notice {
    width: min(1152px, 100% - 96px);
  }
}

@media (min-width: 960px) {
  .VPHome .translation-notice {
    width: min(1152px, 100% - 128px);
  }
}
</style>
