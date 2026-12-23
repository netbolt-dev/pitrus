<script setup lang="ts">
// Segmented control. Rule: it changes the view of the same content, at once, between two and five short options.
// Not to navigate (UiTabs), not in a form (UiRadioGroup). Patterns: Primer SegmentedControl, Apple HIG.
import { ToggleGroupItem, ToggleGroupRoot } from "reka-ui";

withDefaults(defineProps<{ label: string; options: { value: string; label: string }[] }>(), {});
const model = defineModel<string>({ required: true });

function pick(value: unknown): void {
  // A segmented control always has one view chosen: a click on the chosen one leaves it chosen.
  if (typeof value === "string" && value !== "") {
    model.value = value;
  }
}
</script>

<template>
  <ToggleGroupRoot
    :model-value="model"
    type="single"
    class="ui-segmented"
    :aria-label="label"
    @update:model-value="pick"
  >
    <ToggleGroupItem v-for="option in options" :key="option.value" :value="option.value" class="ui-segmented__item">
      {{ option.label }}
    </ToggleGroupItem>
  </ToggleGroupRoot>
</template>

<style>
.ui-segmented {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
}

.ui-segmented__item {
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.ui-segmented__item:hover {
  color: var(--text);
}

.ui-segmented__item[data-state="on"] {
  background: var(--surface);
  color: var(--text);
  font-weight: 500;
  box-shadow: 0 1px 2px rgb(0 0 0 / 18%);
}
</style>
