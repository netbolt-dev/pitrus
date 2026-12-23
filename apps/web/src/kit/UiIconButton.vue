<script setup lang="ts">
// A button with an icon alone. Rule: only for an action whose icon is common (copy, close, more); its label names it
// to assistive technologies and shows in a tooltip. Anything else gets a word (UiButton).
import type { IconName } from "./icons.js";
import UiIcon from "./UiIcon.vue";
import UiTooltip from "./UiTooltip.vue";

defineOptions({ inheritAttrs: false });

withDefaults(
  defineProps<{ label: string; icon: IconName; size?: "md" | "sm"; bordered?: boolean; disabled?: boolean }>(),
  { size: "md" },
);
</script>

<template>
  <UiTooltip :text="label">
    <button
      type="button"
      :class="['ui-icon-button', `ui-icon-button--${size}`, { 'ui-icon-button--bordered': bordered }]"
      :aria-label="label"
      :disabled="disabled"
      v-bind="$attrs"
    >
      <UiIcon :name="icon" :size="size === 'sm' ? 14 : 16" />
    </button>
  </UiTooltip>
</template>
