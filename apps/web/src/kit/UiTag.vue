<script setup lang="ts">
// Tag. Rule: a short datum in a fixed pitch next to a name (a version, "restored"), never a sentence and never a
// state, which is a UiStatus. `words`: a label of a word or two in the font of the text, on a light ground, for what a
// row has rather than a datum ("you", "Master key"). Patterns: Geist Badge.
withDefaults(defineProps<{ words?: boolean }>(), { words: false });
</script>

<template>
  <span :class="['ui-tag', { 'ui-tag--words': words }]"><slot /></span>
</template>

<style>
.ui-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 11px;
  /* Muted, not subtle: a tag stays readable on a row under the pointer. */
  color: var(--muted);
  white-space: nowrap;
}

.ui-tag--words {
  border-color: transparent;
  background: var(--raised);
  font-family: inherit;
  font-size: 12px;
}
</style>
