<script setup lang="ts">
// Tooltip. Rule: it names an icon or gives the exact time, never information the task needs: what it says must be
// found elsewhere, or be the name of its button. It opens on hover and on keyboard focus, and stays open when the
// focus scrolls its trigger into view; a scroll of the page closes it. Patterns: NN/g Tooltip, WAI-ARIA APG Tooltip.
// The trigger is the default slot, a single focusable element.
import { TooltipContent, TooltipPortal, TooltipRoot, TooltipTrigger } from "reka-ui";
import { ref } from "vue";

withDefaults(defineProps<{ text: string; mono?: boolean; side?: "top" | "bottom" | "left" | "right" }>(), {
  side: "top",
});
const open = ref(false);

// A trigger that takes the focus at the edge of the window is scrolled into view by the browser, which tells that
// scroll on its next frame, after the tooltip opened: Reka UI closes a tooltip on any scroll that moves its trigger.
// A scroll told within two frames of the focus comes from the focus itself, and leaves the tooltip open; any later
// one closes it.
let trigger: Element | undefined;
let keep = false;

function scrolled(event: Event): void {
  if (open.value && event.target instanceof Node && trigger && event.target.contains(trigger)) {
    keep = true;
  }
}

function focused(event: FocusEvent): void {
  trigger = event.currentTarget instanceof Element ? event.currentTarget : undefined;
  globalThis.addEventListener("scroll", scrolled, { capture: true });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      keep = false;
      globalThis.removeEventListener("scroll", scrolled, { capture: true });
    });
  });
}

function change(value: boolean): void {
  if (!value && keep) {
    keep = false;
    return;
  }
  open.value = value;
}
</script>

<template>
  <TooltipRoot :open="open" @update:open="change">
    <TooltipTrigger as-child @focus="focused">
      <slot />
    </TooltipTrigger>
    <TooltipPortal>
      <TooltipContent :side="side" :side-offset="6" :class="['ui-tooltip', { mono }]">
        {{ text }}
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>
</template>

<style>
.ui-tooltip {
  z-index: 60;
  max-width: 320px;
  padding: 4px 8px;
  border-radius: var(--radius);
  background: var(--tooltip-bg);
  color: var(--tooltip-text);
  font-size: 12px;
  line-height: 16px;
}
</style>
