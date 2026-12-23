<script setup lang="ts">
// Breadcrumb. Rule: where a page sits, from its section down to it; the last item is the page itself, not a link.
// Patterns: WAI-ARIA APG Breadcrumb.
import { useTexts } from "../i18n/index.js";
import type { NavLink } from "./types.js";

defineProps<{ links: NavLink[] }>();
const { t } = useTexts();
</script>

<template>
  <nav class="ui-breadcrumbs" :aria-label="t('kit.breadcrumb')">
    <ol class="ui-breadcrumbs__list">
      <li v-for="(link, index) in links" :key="link.label" class="ui-breadcrumbs__item">
        <RouterLink v-if="link.to && index < links.length - 1" :to="link.to" class="ui-breadcrumbs__link">
          {{ link.label }}
        </RouterLink>
        <span v-else :aria-current="index === links.length - 1 ? 'page' : undefined">{{ link.label }}</span>
      </li>
    </ol>
  </nav>
</template>

<style>
.ui-breadcrumbs__list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 13px;
  color: var(--muted);
}

.ui-breadcrumbs__item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ui-breadcrumbs__item + .ui-breadcrumbs__item::before {
  content: "/";
  color: var(--subtle);
}

.ui-breadcrumbs__item [aria-current="page"] {
  color: var(--text);
}

.ui-breadcrumbs__link {
  color: var(--muted);
  text-decoration: none;
}

.ui-breadcrumbs__link:hover {
  color: var(--accent-text);
}
</style>
