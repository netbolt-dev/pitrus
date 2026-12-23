<script setup lang="ts">
// Popover. Rule: it opens on a click and may hold links and controls, unlike a tooltip (UiTooltip); it closes with
// Escape or a click outside, and gives the focus back to its trigger. The trigger is the "trigger" slot, a single
// button. Patterns: WAI-ARIA APG Dialog (non-modal), Reka Popover.
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";

withDefaults(defineProps<{ label: string; align?: "start" | "center" | "end" }>(), { align: "start" });
const open = defineModel<boolean>("open", { default: false });
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <slot name="trigger" />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent :align="align" :side-offset="6" class="ui-floating ui-popover" :aria-label="label">
        <slot />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style>
.ui-popover {
  min-width: 240px;
  max-width: 360px;
  padding: 12px;
}
</style>
