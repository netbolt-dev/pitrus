<script setup lang="ts">
// Tabs. Rule: they go from one part of a page to another, and change the address: they are links. To change the view
// of the same content, a segmented control (UiSegmented). Patterns: Primer UnderlineNav, WAI-ARIA APG Tabs.
import type { NavLink } from "./types.js";

defineProps<{ label: string; links: (NavLink & { to: NonNullable<NavLink["to"]> })[] }>();
</script>

<template>
  <nav class="ui-tabs" :aria-label="label">
    <RouterLink
      v-for="link in links"
      :key="link.label"
      :to="link.to"
      class="ui-tabs__link"
      exact-active-class="ui-tabs__link--on"
    >
      {{ link.label }}
    </RouterLink>
  </nav>
</template>

<style>
.ui-tabs {
  display: flex;
  gap: 20px;
  border-bottom: 1px solid var(--line);
  overflow-x: auto;
}

.ui-tabs__link {
  padding: 8px 0 10px;
  margin-bottom: -1px;
  border-bottom: 2px solid transparent;
  color: var(--muted);
  font-size: 13px;
  text-decoration: none;
  white-space: nowrap;
}

.ui-tabs__link:hover {
  color: var(--text);
}

.ui-tabs__link--on {
  border-bottom-color: var(--accent);
  color: var(--text);
  font-weight: 500;
}
</style>
