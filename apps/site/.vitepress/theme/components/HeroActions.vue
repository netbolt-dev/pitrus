<script setup lang="ts">
// The buttons of the home page, under its title and again at its end. The first installs Pitrus once a release exists
// (CHANGELOG.md), and leads to the guides before: the site never sends anyone to install what cannot be pulled yet.
// The second explains how Pitrus works. Centred under the title; at the start of the line at the end of the page,
// under the steps of the installation. Their corners are the interface's, not VitePress's round pills; on a phone they
// stack, as wide as each other.
import { VPButton } from "vitepress/theme-without-fonts";
import { computed } from "vue";

import { data } from "../../../src/releases.data.ts";
import { useLocalePath, useTexts } from "../texts.ts";

const { align = "center" } = defineProps<{ align?: "center" | "start" }>();

const t = useTexts();
const localePath = useLocalePath();

const primary = computed(() =>
  data.latest === null
    ? { text: t.value.actions.documentation, link: localePath("guides/") }
    : { text: t.value.actions.install, link: localePath("guides/install") },
);
</script>

<template>
  <div class="hero-actions" :class="align" data-testid="home-actions">
    <VPButton tag="a" size="big" theme="brand" :text="primary.text" :href="primary.link" />
    <VPButton tag="a" size="big" theme="alt" :text="t.actions.howItWorks" :href="localePath('how-it-works')" />
  </div>
</template>

<style scoped>
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: center;
  margin: 32px 0 0;
}

.hero-actions.start {
  justify-content: flex-start;
  margin: 24px 0;
}

.hero-actions :deep(.VPButton.big) {
  height: 44px;
  padding: 0 20px;
  border-radius: var(--radius-md);
  font-size: 15px;
  line-height: 42px;
}

@media (max-width: 639px) {
  .hero-actions {
    flex-direction: column;
    align-items: stretch;
    width: min(100%, 320px);
    margin-inline: auto;
  }

  .hero-actions.start {
    margin-inline: 0;
  }

  .hero-actions :deep(.VPButton.big) {
    text-align: center;
  }
}
</style>
