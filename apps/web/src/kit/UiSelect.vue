<script setup lang="ts">
// Select. Rule: one answer among more than six options, with no need to search. Up to six, radio buttons
// (UiRadioGroup); beyond a dozen, a searchable list (UiCombobox). As a filter above a table (`filter`), whatever the
// count: its label inside the button before the value, dashed while it keeps the default value (`filterDefault`), and
// "Clear the filters" beside it once one is set. No option has an empty value, which Reka UI keeps for no choice: "All"
// takes a word of its own. Patterns: WAI-ARIA APG Select-only combobox, NN/g, Linear.
// Its list is positioned against the trigger (popper) and has no Reka UI viewport, whose <style> element the content
// security policy would block (docs/adr/0025).
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
} from "reka-ui";
import { computed, useId } from "vue";

import { useTexts } from "../i18n/index.js";
import type { ChoiceOption } from "./types.js";
import { warnOverLimit } from "./usage.js";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    options: ChoiceOption[];
    hint?: string | undefined;
    placeholder?: string | undefined;
    hideLabel?: boolean;
    size?: "md" | "sm";
    disabled?: boolean;
    filter?: boolean;
    /** The value a filter takes when it filters nothing. */
    filterDefault?: string | undefined;
  }>(),
  { hint: undefined, placeholder: undefined, size: "md", filterDefault: undefined },
);
const model = defineModel<string | undefined>();
const { t } = useTexts();
const id = useId();
const chosen = computed(() => props.options.find((option) => option.value === model.value));
warnOverLimit("UiSelect", () => props.options.length, 12, "UiCombobox");
</script>

<template>
  <div :class="['ui-field', { 'ui-select-filter': filter }]">
    <span :id="`${id}-label`" :class="['ui-field__label', { 'visually-hidden': hideLabel || filter }]">{{
      label
    }}</span>
    <SelectRoot
      :model-value="model ?? ''"
      :disabled="disabled"
      @update:model-value="(value) => (model = value as string)"
    >
      <SelectTrigger
        :class="[
          'ui-select',
          `ui-select--${size}`,
          { 'ui-select--filter': filter, 'ui-select--unset': filter && model === filterDefault },
        ]"
        :aria-labelledby="`${id}-label`"
        :aria-describedby="hint ? `${id}-hint` : undefined"
      >
        <span v-if="filter" class="ui-select__on" aria-hidden="true">{{ label }}</span>
        <SelectValue :placeholder="placeholder ?? t('kit.choose')" class="ui-select__value">
          <span :lang="chosen?.lang">{{ chosen?.label ?? placeholder ?? t("kit.choose") }}</span>
        </SelectValue>
        <UiIcon :name="filter ? 'chevronDown' : 'chevronUpDown'" :size="14" class="subtle" />
      </SelectTrigger>
      <SelectPortal>
        <SelectContent position="popper" :side-offset="4" class="ui-floating ui-select__list">
          <SelectItem v-for="option in options" :key="option.value" :value="option.value" class="ui-option">
            <SelectItemText class="ui-option__label" :lang="option.lang">{{ option.label }}</SelectItemText>
            <span v-if="option.meta" class="ui-option__meta">{{ option.meta }}</span>
            <span class="ui-option__check">
              <SelectItemIndicator><UiIcon name="check" :size="14" /></SelectItemIndicator>
            </span>
          </SelectItem>
        </SelectContent>
      </SelectPortal>
    </SelectRoot>
    <span v-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
  </div>
</template>

<style>
.ui-select {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  max-width: 340px;
  height: 36px;
  padding: 0 10px 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.ui-select--sm {
  width: auto;
  height: 30px;
}

.ui-select-filter {
  display: inline-flex;
}

.ui-select--filter {
  width: auto;
  height: 28px;
  gap: 6px;
  padding: 0 8px 0 10px;
  background: var(--surface);
  font-size: 13px;
}

.ui-select--filter .ui-select__value {
  font-weight: 500;
}

.ui-select--unset {
  border-style: dashed;
}

.ui-select__on {
  color: var(--muted);
}

.ui-select__value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-select__list {
  width: var(--reka-select-trigger-width);
  max-height: min(320px, var(--reka-select-content-available-height));
  overflow-y: auto;
}
</style>
