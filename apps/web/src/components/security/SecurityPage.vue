<script setup lang="ts">
// A page below the security (docs/adr/0057): its place in the settings, its gesture, and at the side what changes with
// it, so that nobody has to guess.
import { useTexts } from "../../i18n/index.js";
import { UiPageHeader } from "../../kit/index.js";
import { useTrail } from "../../trail.js";

const props = defineProps<{
  title: string;
  lead: string;
  /** Whether the page is reached from that of the ways in. */
  belowWays?: boolean;
  facts?: readonly { readonly title: string; readonly text: string }[];
}>();
const { t } = useTexts();
useTrail(() => [
  { label: t("security.title"), to: { name: "security" } },
  ...(props.belowWays ? [{ label: t("security.ways.title"), to: { name: "security-ways" } }] : []),
  { label: props.title },
]);
</script>

<template>
  <UiPageHeader class="head" :title="title" :subtitle="lead" />
  <div :class="['columns', { 'columns--alone': !facts?.length && !$slots.aside }]">
    <div class="columns__main"><slot /></div>
    <aside v-if="facts?.length || $slots.aside" class="columns__aside" :aria-label="t('visit.why')">
      <div v-for="fact in facts" :key="fact.title" class="columns__fact">
        <h2 class="columns__fact-title">{{ fact.title }}</h2>
        <p>{{ fact.text }}</p>
      </div>
      <slot name="aside" />
    </aside>
  </div>
</template>

<style scoped>
.head {
  margin-bottom: 24px;
}

.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 320px);
  align-items: start;
  gap: 32px 48px;
}

.columns--alone {
  grid-template-columns: minmax(0, 760px);
}

.columns__main {
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
}

.columns__aside {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}

.columns__fact {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
  text-wrap: pretty;
}

.columns__fact-title {
  font-size: 13px;
  line-height: 20px;
  color: var(--text);
}

@media (width <= 1000px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
