<script setup lang="ts">
// A list of ranges of time, in order: each with what it covers and its duration, a solid green rule at its left
// when it can be reached, a dotted red one for a gap, with a line under it that says what is missing. Rule: to show
// a window and its gaps next to the choice of a moment in it, never to choose; the tone is said by the note, the
// colour only confirms it. Patterns: Supabase PITR, Neon Restore, Atlassian Statuspage incidents.
import type { RangeItem } from "./types.js";

defineProps<{ label: string; items: RangeItem[] }>();
</script>

<template>
  <ul class="ui-range-list" :aria-label="label">
    <li v-for="item in items" :key="item.key" :class="['ui-range-list__item', `ui-range-list__item--${item.tone}`]">
      <span class="ui-range-list__text mono">{{ item.text }}</span>
      <span class="ui-range-list__duration">{{ item.duration }}</span>
      <span v-if="item.note" class="ui-range-list__note">{{ item.note }}</span>
    </li>
  </ul>
</template>

<style>
.ui-range-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-range-list__item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 12px;
  padding-left: 12px;
  border-left: 3px solid var(--ok);
}

.ui-range-list__item--gap {
  border-left: 3px dotted var(--err);
}

.ui-range-list__text {
  font-size: 13px;
}

.ui-range-list__duration {
  font-size: 12px;
  color: var(--muted);
  text-align: right;
  white-space: nowrap;
}

.ui-range-list__note {
  grid-column: 1 / -1;
  font-size: 12px;
  color: var(--err);
}
</style>
