<script setup lang="ts">
// The language of the interface. Rule: a button that shows the flag of the language in use, and opens the languages,
// each with its flag and its name in its own language, the one in use ticked. The choice applies at once. `wide`
// writes the name next to the flag, where there is room for it, as in the menu of a phone.
// Patterns: WAI-ARIA APG Menu Button (menuitemradio), Stripe, Vercel.
import {
  DropdownMenuContent,
  DropdownMenuItemIndicator,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "reka-ui";
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import type { ChoiceOption } from "./types.js";
import UiFlag from "./UiFlag.vue";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(defineProps<{ label: string; options: ChoiceOption[]; wide?: boolean }>(), { wide: false });
const model = defineModel<string>({ required: true });
const { t } = useTexts();
const current = computed(() => props.options.find((option) => option.value === model.value));
const named = computed(() => t("kit.labelValue", { label: props.label, value: current.value?.label ?? "" }));

function pick(value: unknown): void {
  if (typeof value === "string") {
    model.value = value;
  }
}
</script>

<template>
  <DropdownMenuRoot :modal="false">
    <DropdownMenuTrigger :class="['ui-language', { 'ui-language--wide': wide }]" :aria-label="named">
      <UiFlag :lang="current?.lang ?? model" />
      <span v-if="wide" :lang="current?.lang">{{ current?.label }}</span>
      <UiIcon name="chevronDown" :size="14" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent align="end" :side-offset="4" class="ui-floating ui-language__menu" :aria-label="label">
        <DropdownMenuRadioGroup :model-value="model" @update:model-value="pick">
          <DropdownMenuRadioItem
            v-for="option in options"
            :key="option.value"
            :value="option.value"
            class="ui-option ui-language__item"
          >
            <UiFlag :lang="option.lang ?? option.value" />
            <span class="ui-option__label" :lang="option.lang">{{ option.label }}</span>
            <DropdownMenuItemIndicator class="ui-language__tick">
              <UiIcon name="check" :size="14" />
            </DropdownMenuItemIndicator>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<style>
.ui-language {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.ui-language:hover,
.ui-language[data-state="open"] {
  background: var(--hover);
  color: var(--text);
}

.ui-language--wide {
  gap: 10px;
  height: 44px;
  padding: 0 12px;
  border-color: var(--line-strong);
  border-radius: 10px;
  color: var(--text);
  font-size: 14px;
}

.ui-language__menu {
  width: 220px;
}

.ui-language__item {
  gap: 10px;
}

.ui-language__tick {
  display: inline-flex;
  margin-left: auto;
  color: var(--muted);
}
</style>
