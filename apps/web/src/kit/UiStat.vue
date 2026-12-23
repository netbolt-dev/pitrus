<script setup lang="ts">
// Figure. Rule: two to four large figures at the top of a page, no more: what one looks at first (the history kept,
// the last minute restorable). The detail goes in the list below. Patterns: Mercury.
// On the overview, four figures in a frame (`ui-stats--framed`), one per cell; `tone` "err" colours a figure that
// counts failures, never another.
withDefaults(
  defineProps<{
    label: string;
    value: string;
    detail?: string | undefined;
    accent?: boolean;
    tone?: "err" | undefined;
  }>(),
  { detail: undefined, tone: undefined },
);
</script>

<template>
  <div class="ui-stat">
    <span class="ui-stat__label">{{ label }}</span>
    <span
      :class="['ui-stat__value', 'mono', { 'ui-stat__value--accent': accent, 'ui-stat__value--err': tone === 'err' }]"
      >{{ value }}</span
    >
    <span v-if="detail" class="ui-stat__detail">{{ detail }}</span>
  </div>
</template>

<style>
.ui-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 48px;
}

.ui-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ui-stat__label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--muted);
}

.ui-stat__value {
  font-size: 28px;
  line-height: 36px;
  font-weight: 500;
  letter-spacing: -0.02em;
}

.ui-stat__value--accent {
  color: var(--accent-text);
}

.ui-stat__value--err {
  color: var(--err);
}

.ui-stats--framed {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.ui-stats--framed .ui-stat {
  padding: 16px 20px;
  border-left: 1px solid var(--line);
}

.ui-stats--framed .ui-stat:first-child {
  border-left: 0;
}

.ui-stats--framed .ui-stat__label {
  font-weight: 400;
  color: var(--muted);
}

.ui-stats--framed .ui-stat__value {
  margin-top: 2px;
  font-family: inherit;
  font-size: 22px;
  line-height: 30px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.ui-stats--framed .ui-stat__detail {
  color: var(--muted);
}

.ui-stat__detail {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}
</style>
