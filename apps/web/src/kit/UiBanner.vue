<script setup lang="ts">
// Banner. Rule: a state that lasts, at the top of the page it concerns, until it is settled. One line, and a link to
// where one acts (the "action" slot). `announce` for a banner that appears after the person acted (a sign-in, a
// check): assistive technologies read it out as a status. Patterns: Primer Banner, Geist Note.
import type { Tone } from "./types.js";

withDefaults(defineProps<{ tone?: Exclude<Tone, "ok" | "none">; announce?: boolean }>(), { tone: "warn" });
</script>

<template>
  <div :class="['ui-banner', `ui-banner--${tone}`]" :role="announce ? 'status' : undefined">
    <span class="ui-dot" :class="`ui-dot--${tone}`" aria-hidden="true" />
    <span class="ui-banner__text"><slot /></span>
    <span v-if="$slots.action" class="ui-banner__action"><slot name="action" /></span>
  </div>
</template>

<style>
.ui-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  font-size: 13px;
  line-height: 20px;
}

.ui-banner--err {
  background: color-mix(in srgb, var(--err) 10%, transparent);
}

.ui-banner--warn {
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}

.ui-banner--info {
  background: color-mix(in srgb, var(--info) 10%, transparent);
}

.ui-banner__text {
  flex: 1;
}

.ui-banner__action {
  flex: none;
  font-weight: 500;
}
</style>
