<script setup lang="ts">
// A level among three, in a word, with three bars that repeat it at a glance. Rule: to compare a few choices on one
// quality, such as the protection of a way to sign in; the word alone says it, the bars only show it. The lowest level
// is in the colour of an error: it is the one to avoid. A quantity or a progress is UiProgress.
// Patterns: Apple HIG Level indicators, Material Password strength.
defineProps<{ label: string; word: string; level: 1 | 2 | 3 }>();
</script>

<template>
  <div class="ui-level">
    <p class="ui-level__head">
      <span class="ui-level__label">{{ label }}</span>
      <span :class="['ui-level__word', { 'ui-level__word--low': level === 1 }]">{{ word }}</span>
    </p>
    <div class="ui-level__bars" aria-hidden="true">
      <span
        v-for="bar in 3"
        :key="bar"
        :class="['ui-level__bar', bar <= level && (level === 1 ? 'ui-level__bar--low' : 'ui-level__bar--on')]"
      />
    </div>
  </div>
</template>

<style>
.ui-level {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ui-level__head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  line-height: 20px;
}

.ui-level__label {
  color: var(--muted);
}

.ui-level__word {
  font-weight: 600;
}

.ui-level__word--low {
  color: var(--err);
}

.ui-level__bars {
  display: flex;
  gap: 6px;
}

.ui-level__bar {
  flex: 1;
  height: 6px;
  border-radius: 3px;
  background: var(--line-strong);
}

.ui-level__bar--on {
  background: var(--ok);
}

.ui-level__bar--low {
  background: var(--err);
}
</style>
