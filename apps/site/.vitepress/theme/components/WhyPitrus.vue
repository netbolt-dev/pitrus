<script setup lang="ts">
// Why Pitrus, on the home page: six benefits, each with its icon, a title and a sentence or two. A list, which reads in
// order without the grid; three columns on a wide screen, two on a tablet, one on a phone.
import type { IconName } from "./SiteIcon.vue";
import SiteIcon from "./SiteIcon.vue";
import { useTexts } from "../texts.ts";

const t = useTexts();
/** The icon of each benefit, in the order of the texts. */
const ICONS: readonly IconName[] = ["image", "lock", "plug", "restored", "bell", "check"];
</script>

<template>
  <ul class="why" data-testid="why-pitrus">
    <li v-for="(item, index) in t.why.items" :key="item.title">
      <SiteIcon :name="ICONS[index] ?? 'check'" :size="22" />
      <strong>{{ item.title }}</strong>
      <span>{{ item.text }}</span>
    </li>
  </ul>
</template>

<style scoped>
/* One panel divided by lines: reasons to read, not controls, which alone are drawn as cards on the page. */
.why {
  display: grid;
  grid-template-columns: 1fr;
  gap: 1px;
  margin: 24px 0 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--line);
  list-style: none;
}

.why li {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 24px;
  background: var(--bg);
  line-height: 22px;
}

.why :deep(.site-icon) {
  color: var(--accent-text);
}

.why strong {
  color: var(--text);
  font-size: 16px;
  font-weight: 600;
}

.why span {
  color: var(--muted);
  font-size: 14px;
}

@media (min-width: 640px) {
  .why {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 960px) {
  .why {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
