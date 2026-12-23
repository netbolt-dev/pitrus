<script setup lang="ts">
// Filters. Rule: above a table, each applied filter becomes a chip that says what it is on, removed in one click; the
// slot holds the menu that adds one (UiMenu). Patterns: Linear, Vercel.
import { useTexts } from "../i18n/index.js";
import type { AppliedFilter } from "./types.js";
import UiIcon from "./UiIcon.vue";

defineProps<{ label: string; filters: AppliedFilter[] }>();
const emit = defineEmits<{ remove: [key: string] }>();
const { t } = useTexts();
</script>

<template>
  <div class="ui-filters" role="group" :aria-label="label">
    <span v-for="filter in filters" :key="filter.key" class="ui-filter">
      <span class="ui-filter__on">{{ filter.label }}</span>
      <span class="ui-filter__value">{{ filter.value }}</span>
      <button
        type="button"
        class="ui-filter__remove"
        :aria-label="t('kit.removeFilter', { name: filter.label })"
        @click="emit('remove', filter.key)"
      >
        <UiIcon name="x" :size="12" />
      </button>
    </span>
    <slot />
  </div>
</template>

<style>
.ui-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ui-filter {
  display: inline-flex;
  align-items: center;
  height: 28px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  font-size: 13px;
  overflow: hidden;
}

.ui-filter__on {
  padding: 0 8px;
  color: var(--muted);
  border-right: 1px solid var(--line);
}

.ui-filter__value {
  padding: 0 6px 0 8px;
}

.ui-filter__remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.ui-filter__remove:hover {
  background: var(--hover);
  color: var(--text);
}
</style>
