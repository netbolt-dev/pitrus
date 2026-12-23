<script setup lang="ts">
// Empty state. Rule: one sentence that says what will appear here, and the gesture that makes it appear (the default
// slot, a UiButton). A title of a few words above it when the empty place is the whole of a page or a section, such
// as "No database protected". With an `icon`, the whole of a page or a section left empty: centred in a dashed frame,
// the icon of what will appear above the title. Patterns: Primer Blankslate, Geist Empty State.
import type { IconName } from "./icons.js";
import UiIcon from "./UiIcon.vue";

withDefaults(defineProps<{ text: string; title?: string | undefined; icon?: IconName | undefined }>(), {
  title: undefined,
  icon: undefined,
});
</script>

<template>
  <div :class="['ui-empty', { 'ui-empty--framed': icon }]">
    <span v-if="icon" class="ui-empty__icon" aria-hidden="true"><UiIcon :name="icon" :size="18" /></span>
    <p v-if="title" class="ui-empty__title">{{ title }}</p>
    <p class="ui-empty__text">{{ text }}</p>
    <div v-if="$slots.default" class="actions"><slot /></div>
  </div>
</template>

<style>
.ui-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 32px 0;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}

.ui-empty__title {
  font-weight: 600;
}

.ui-empty__title + .ui-empty__text {
  margin-top: -8px;
}

.ui-empty__text {
  color: var(--muted);
}

.ui-empty--framed {
  align-items: center;
  gap: 6px;
  padding: 40px 24px;
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  text-align: center;
}

.ui-empty--framed .ui-empty__title + .ui-empty__text {
  margin-top: 0;
}

.ui-empty--framed .ui-empty__text {
  max-width: 420px;
  font-size: 13px;
}

.ui-empty--framed .actions {
  margin-top: 10px;
}

.ui-empty__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin-bottom: 6px;
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--subtle);
}
</style>
