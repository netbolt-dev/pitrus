<script setup lang="ts">
// The initials of a person. Rule: always next to their name, which it never replaces, so hidden from assistive
// technologies. `absent` draws a dashed circle without initials, for an action no one signed in did.
// Patterns: Linear, GitHub.
import { computed } from "vue";

const props = withDefaults(defineProps<{ name?: string; size?: "sm" | "md"; absent?: boolean }>(), {
  name: "",
  size: "sm",
  absent: false,
});

/** The first letter of the first two words, as a person writes them; one word gives one letter. */
const initials = computed(() =>
  props.name
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase(),
);
</script>

<template>
  <span :class="['ui-avatar', `ui-avatar--${size}`, { 'ui-avatar--absent': absent }]" aria-hidden="true">
    <template v-if="!absent">{{ initials }}</template>
  </span>
</template>

<style>
.ui-avatar {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--raised);
  color: var(--muted);
  font-weight: 600;
  line-height: 1;
}

.ui-avatar--sm {
  width: 24px;
  height: 24px;
  font-size: 10px;
}

.ui-avatar--md {
  width: 36px;
  height: 36px;
  font-size: 13px;
}

.ui-avatar--absent {
  border-style: dashed;
  background: transparent;
}
</style>
