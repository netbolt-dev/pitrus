<script setup lang="ts">
// Button. Rule: one primary button per screen or dialog, with a verb rather than "OK". While a request runs, the
// button keeps its place and width and shows that it works (loading). A disabled button says why next to it, never in
// a tooltip. "danger" is for a gesture that destroys, which then asks for a typed confirmation (UiConfirmDialog).
// "accent" is a text in the orange of links, without a frame: the one gesture of a section's head on a phone, where a
// framed button would weigh more than the section itself.
// With `to`, it is a link of the interface that looks like a button; with `href`, a link to another site.
// Patterns: Primer Button, Geist Button, WAI-ARIA APG Button.
import type { RouteLocationRaw } from "vue-router";

import type { IconName } from "./icons.js";
import UiIcon from "./UiIcon.vue";
import UiSpinner from "./UiSpinner.vue";

withDefaults(
  defineProps<{
    variant?: "primary" | "secondary" | "ghost" | "accent" | "danger";
    size?: "md" | "sm";
    type?: "button" | "submit";
    icon?: IconName | undefined;
    loading?: boolean;
    disabled?: boolean;
    to?: RouteLocationRaw | undefined;
    href?: string | undefined;
  }>(),
  { icon: undefined, to: undefined, href: undefined, variant: "secondary", size: "md", type: "button" },
);
</script>

<template>
  <RouterLink v-if="to !== undefined" :to="to" :class="['ui-button', `ui-button--${variant}`, `ui-button--${size}`]">
    <UiIcon v-if="icon" :name="icon" :size="size === 'sm' ? 14 : 15" />
    <slot />
  </RouterLink>
  <a
    v-else-if="href !== undefined"
    :href="href"
    target="_blank"
    rel="noopener noreferrer"
    :class="['ui-button', `ui-button--${variant}`, `ui-button--${size}`]"
  >
    <UiIcon v-if="icon" :name="icon" :size="size === 'sm' ? 14 : 15" />
    <slot />
  </a>
  <button
    v-else
    :type="type"
    :class="['ui-button', `ui-button--${variant}`, `ui-button--${size}`]"
    :disabled="disabled || loading"
    :aria-busy="loading ? 'true' : undefined"
  >
    <UiSpinner v-if="loading" :size="14" />
    <UiIcon v-else-if="icon" :name="icon" :size="size === 'sm' ? 14 : 15" />
    <slot />
  </button>
</template>

<style>
.ui-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  background: transparent;
  color: var(--text);
}

.ui-button--sm {
  height: 28px;
  padding: 0 10px;
  font-size: 13px;
}

.ui-button--primary {
  padding: 0 14px;
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}

.ui-button--primary:hover {
  background: color-mix(in srgb, var(--accent) 88%, white);
  color: var(--on-accent);
}

.ui-button--secondary {
  border-color: var(--line-strong);
}

.ui-button--secondary:hover {
  background: var(--hover);
  color: var(--text);
}

.ui-button--ghost {
  color: var(--muted);
}

.ui-button--ghost:hover {
  background: var(--hover);
  color: var(--text);
}

.ui-button--accent {
  color: var(--accent-text);
}

.ui-button--accent:hover {
  background: var(--hover);
  color: var(--accent-hover);
}

.ui-button--danger {
  padding: 0 14px;
  border-color: color-mix(in srgb, var(--err) 55%, transparent);
  color: var(--err);
  font-weight: 600;
}

.ui-button--danger:hover {
  background: color-mix(in srgb, var(--err) 10%, transparent);
  color: var(--err);
}

.ui-button:disabled {
  opacity: 0.45;
  cursor: default;
}

.ui-button[aria-busy="true"] {
  opacity: 1;
  cursor: progress;
}
</style>
