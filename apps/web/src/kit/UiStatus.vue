<script setup lang="ts">
// State. Rule: a dot and a word, without a background; the word carries the meaning, the colour confirms it. Red and
// yellow only when there is something to do; "none" (a hollow dot) for what is not protected. `pill` puts it in a
// thin outline, still without a background, once on a page, next to its title: the state of the subject of the page.
// Patterns: Vercel, Linear.
import type { Tone } from "./types.js";

withDefaults(defineProps<{ tone?: Tone; pill?: boolean }>(), { tone: "ok", pill: false });
</script>

<template>
  <span :class="['ui-status', { 'ui-status--pill': pill }]">
    <span class="ui-dot" :class="`ui-dot--${tone}`" aria-hidden="true" />
    <slot />
  </span>
</template>

<style>
.ui-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.ui-status--pill {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  white-space: nowrap;
}

.ui-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 999px;
}

.ui-dot--ok {
  background: var(--ok);
}

.ui-dot--warn {
  background: var(--warn);
}

.ui-dot--err {
  background: var(--err);
}

.ui-dot--info {
  background: var(--info);
}

.ui-dot--none {
  border: 1px solid var(--subtle);
}
</style>
