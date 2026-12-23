<script setup lang="ts">
// An icon of the kit (icons.ts), hidden from assistive technologies: the word next to it, or the label of its button,
// says what it means.
import { ICONS, type IconName } from "./icons.js";

withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 16 });
</script>

<template>
  <svg
    class="ui-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="ICONS[name]" />
  </svg>
</template>

<style>
.ui-icon {
  flex: none;
}
</style>
