<script setup lang="ts">
// VitePress's home page (VPHome.vue), copied from VitePress 2.0.0-alpha.21, the one change its root: a <main>, the
// landmark of the page's content, which VitePress gives a page of text (VPDoc) but not its home page. config.ts puts
// it in the place of VPHome.vue (VitePress's "Overriding Internal Components"); test/site-home.test.ts fails when the
// installed VitePress is another version, so that this copy is compared with its new original at each upgrade.
import { useData } from "vitepress";
import VPHomeContent from "vitepress/dist/client/theme-default/components/VPHomeContent.vue";
import VPHomeFeatures from "vitepress/dist/client/theme-default/components/VPHomeFeatures.vue";
import VPHomeHero from "vitepress/dist/client/theme-default/components/VPHomeHero.vue";
const { frontmatter, theme } = useData();
</script>

<template>
  <main class="VPHome" :class="{ 'external-link-icon-enabled': theme.externalLinkIcon }">
    <slot name="home-hero-before" />
    <VPHomeHero>
      <template #home-hero-info-before><slot name="home-hero-info-before" /></template>
      <template #home-hero-info><slot name="home-hero-info" /></template>
      <template #home-hero-info-after><slot name="home-hero-info-after" /></template>
      <template #home-hero-actions-after><slot name="home-hero-actions-after" /></template>
      <template #home-hero-actions-before-actions><slot name="home-hero-actions-before-actions" /></template>
      <template #home-hero-image><slot name="home-hero-image" /></template>
    </VPHomeHero>
    <slot name="home-hero-after" />

    <slot name="home-features-before" />
    <VPHomeFeatures />
    <slot name="home-features-after" />

    <VPHomeContent v-if="frontmatter.markdownStyles !== false">
      <Content />
    </VPHomeContent>
    <Content v-else />
  </main>
</template>

<style scoped>
.VPHome {
  overflow-x: clip;
  margin-bottom: 6rem;
}

@media (min-width: 48rem) {
  .VPHome {
    margin-bottom: 8rem;
  }
}
</style>
