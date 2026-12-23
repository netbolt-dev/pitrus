<script setup lang="ts">
// The footer of every page: the documentation, the code, the release notes, how to report a vulnerability, the legal
// notice, the license, and the independence of Pitrus from the Dokploy project.
import { useData } from "vitepress";
// From the theme without its fonts: the entry "vitepress/theme" imports the default theme's fonts.css, and every page
// would then preload Inter, which the site never shows.
import { useLayout } from "vitepress/theme-without-fonts";
import { computed } from "vue";

import { REPOSITORY_BRANCH, REPOSITORY_URL } from "../../site.ts";
import { useLocalePath, useTexts } from "../texts.ts";

const t = useTexts();
const at = useLocalePath();
const { frontmatter, page } = useData();
const { isHome, hasSidebar } = useLayout();
// The page of an address that does not exist centres its few lines: the footer centres its own under them.
const isNotFound = computed(() => page.value.isNotFound === true);
// The comparison and any page that asks for the width (style.css) set their text wider than a reading column.
const isWide = computed(() =>
  String(frontmatter.value.pageClass ?? "")
    .split(/\s+/u)
    .includes("wide-page"),
);
</script>

<template>
  <footer
    v-if="frontmatter.footer !== false"
    class="site-footer"
    :class="{
      'is-home': isHome,
      'is-centred': isNotFound,
      'has-sidebar': hasSidebar && !isNotFound,
      'is-wide': isWide && !hasSidebar,
    }"
  >
    <nav class="links" :aria-label="t.sidebar.about">
      <a :href="at('guides/')">{{ t.nav.docs }}</a>
      <a :href="REPOSITORY_URL">{{ t.footer.sourceCode }}</a>
      <a :href="at('releases')">{{ t.footer.releases }}</a>
      <a :href="at('security#report-a-vulnerability')">{{ t.footer.reportVulnerability }}</a>
      <a :href="at('legal')">{{ t.footer.legal }}</a>
      <a :href="`${REPOSITORY_URL}/blob/${REPOSITORY_BRANCH}/LICENSE`">{{ t.footer.license }}</a>
    </nav>
    <p class="independence">{{ t.footer.independence }}</p>
  </footer>
</template>

<style scoped>
/*
 * The footer spans the width of the page, under the sidebar's edge when there is one, and its text starts where the
 * page's text starts and ends where its content ends (the outline included), at each width. The numbers are those
 * of VitePress's layout (VPDoc, VPContent, VPHero, VPHomeContent) and of the wide page (style.css): --start and --end
 * are the distances from the footer's edges to that column. A percentage of padding is one of the layout's width.
 */
.site-footer {
  /* A page of text: its reading column of 688 px, centred, then beside its outline from 1280 px. */
  --start: max(24px, (100% - 688px) / 2);
  --end: var(--start);
  position: relative;
  z-index: 10;
  /* The one gap between a page's last line and the footer (style.css). */
  margin-top: 96px;
  padding: 24px var(--end) 24px var(--start);
  border-top: 1px solid var(--line);
  background: var(--bg);
  color: var(--muted);
  font-size: 14px;
  line-height: 22px;
}

@media (min-width: 1280px) {
  .site-footer {
    --start: calc((100% - 992px) / 2 + 32px);
    --end: calc((100% - 992px) / 2);
  }
}

@media (min-width: 1440px) {
  .site-footer {
    --start: calc((100% - 1104px) / 2 + 80px);
    --end: calc((100% - 1104px) / 2 + 32px);
  }
}

/* A page with the sidebar: the footer starts at its edge. */
@media (min-width: 960px) {
  .site-footer.has-sidebar {
    --start: max(64px, (100% - 1088px) / 2 + 64px);
    --end: var(--start);
    margin-left: var(--vp-sidebar-width);
  }
}

@media (min-width: 1280px) {
  .site-footer.has-sidebar {
    --start: max(64px, (100% - 1344px) / 2 + 64px);
    --end: 32px;
  }
}

@media (min-width: 1440px) {
  .site-footer.has-sidebar {
    --start: 112px;
    --end: calc((100% - var(--vp-layout-max-width)) / 2 + 32px);
    margin-left: calc((100% - (var(--vp-layout-max-width) - 64px)) / 2 + var(--vp-sidebar-width) - 32px);
  }
}

/* A wide page, without outline: its column of 1104 px less its margins. */
.site-footer.is-wide {
  --start: 24px;
  --end: 24px;
}

@media (min-width: 768px) {
  .site-footer.is-wide {
    --start: 32px;
    --end: 32px;
  }
}

@media (min-width: 960px) {
  .site-footer.is-wide {
    --start: max(64px, (100% - 1104px) / 2 + 32px);
    --end: var(--start);
  }
}

/* The home page: the column of its hero and its sections, 1152 px at most. */
@media (min-width: 640px) {
  .site-footer.is-home {
    --start: 48px;
    --end: 48px;
  }
}

@media (min-width: 960px) {
  .site-footer.is-home {
    --start: max(64px, (100% - 1152px) / 2);
    --end: var(--start);
  }
}

.links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  margin-bottom: 12px;
}

/* Each link whole on its line: a narrow window moves a link to the next, never the end of its name. */
.links a {
  color: var(--text);
  text-decoration: none;
  white-space: nowrap;
}

.links a:hover {
  color: var(--accent-text);
  text-decoration: underline;
}

.independence {
  margin: 0;
}

/* Centred under the page of a missing address: as far from both edges, at every width. */
.site-footer.is-centred {
  --start: max(24px, (100% - 992px) / 2);
  --end: var(--start);
  text-align: center;
}

.site-footer.is-centred .links {
  justify-content: center;
}
</style>
