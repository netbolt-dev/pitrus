<script setup lang="ts">
// Searchable list. Rule: as soon as there are more than a dozen options; one types, the list narrows, the part found
// stands out. With `multiple`: the choices stay visible as tags removed in one click, with Select all and Clear; for a
// few options, checkboxes are enough (UiCheckbox). Patterns: WAI-ARIA APG Combobox, Visa Multiselect, SAP
// MultiComboBox. Its list has no Reka UI viewport, whose <style> element the content security policy would block.
import {
  ComboboxAnchor,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxPortal,
  ComboboxRoot,
  ComboboxTrigger,
} from "reka-ui";
import { computed, ref, useId } from "vue";

import { useTexts } from "../i18n/index.js";
import { findMatch } from "./match.js";
import type { ChoiceOption } from "./types.js";
import UiHighlight from "./UiHighlight.vue";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    options: ChoiceOption[];
    hint?: string | undefined;
    placeholder?: string | undefined;
    multiple?: boolean;
    /** What an empty choice means, shown in place of the tags, such as "Every database". */
    noneLabel?: string | undefined;
  }>(),
  { hint: undefined, placeholder: undefined, noneLabel: undefined },
);
const model = defineModel<string | string[] | undefined>();
const { t, locale } = useTexts();
const id = useId();
const query = ref("");

const shown = computed(() =>
  props.options.filter((option) => findMatch(option.label, query.value, locale.value) !== undefined),
);
const chosen = computed(() => (Array.isArray(model.value) ? model.value : []));
const labelOf = (value: string) => props.options.find((option) => option.value === value)?.label ?? value;
const displayValue = (value: unknown) => (typeof value === "string" ? labelOf(value) : "");

function remove(value: string): void {
  model.value = chosen.value.filter((candidate) => candidate !== value);
}
</script>

<template>
  <div class="ui-field">
    <span :id="`${id}-label`" class="ui-field__label">{{ label }}</span>
    <div v-if="multiple" class="ui-tags">
      <span v-for="value in chosen" :key="value" class="ui-tag-chip">
        <span class="mono">{{ labelOf(value) }}</span>
        <button
          type="button"
          class="ui-tag-chip__remove"
          :aria-label="t('kit.remove', { name: labelOf(value) })"
          @click="remove(value)"
        >
          <UiIcon name="x" :size="12" />
        </button>
      </span>
      <span v-if="chosen.length === 0 && noneLabel" class="muted small">{{ noneLabel }}</span>
      <span class="ui-tags__tools">
        <button type="button" class="ui-link-button" @click="model = options.map((option) => option.value)">
          {{ t("kit.selectAll") }}
        </button>
        <button type="button" class="ui-link-button" :disabled="chosen.length === 0" @click="model = []">
          {{ t("kit.clear") }}
        </button>
      </span>
    </div>
    <ComboboxRoot
      :model-value="model ?? (multiple ? [] : null)"
      :multiple="multiple"
      ignore-filter
      :reset-search-term-on-blur="!multiple"
      open-on-click
      class="ui-combobox"
      @update:model-value="(value) => (model = value as string | string[])"
    >
      <ComboboxAnchor class="ui-combobox__anchor">
        <UiIcon name="search" :size="14" class="subtle" />
        <ComboboxInput
          v-model="query"
          class="ui-combobox__input"
          :display-value="multiple ? () => '' : displayValue"
          :placeholder="placeholder ?? t('kit.search')"
          :aria-labelledby="`${id}-label`"
          :aria-describedby="hint ? `${id}-hint` : undefined"
          autocomplete="off"
        />
        <ComboboxTrigger class="ui-combobox__trigger">
          <UiIcon name="chevronUpDown" :size="14" />
        </ComboboxTrigger>
      </ComboboxAnchor>
      <ComboboxPortal>
        <ComboboxContent position="popper" :side-offset="4" class="ui-floating ui-combobox__list">
          <ComboboxEmpty class="ui-combobox__empty">{{ t("kit.noResults") }}</ComboboxEmpty>
          <ComboboxItem
            v-for="option in shown"
            :key="option.value"
            :value="option.value"
            :text-value="option.label"
            class="ui-option"
          >
            <span v-if="multiple" class="ui-combobox__box" aria-hidden="true">
              <ComboboxItemIndicator><UiIcon name="check" :size="12" /></ComboboxItemIndicator>
            </span>
            <UiHighlight class="ui-option__label" :text="option.label" :query="query" />
            <span v-if="option.meta" class="ui-option__meta">{{ option.meta }}</span>
            <span v-if="!multiple" class="ui-option__check">
              <ComboboxItemIndicator><UiIcon name="check" :size="14" /></ComboboxItemIndicator>
            </span>
          </ComboboxItem>
        </ComboboxContent>
      </ComboboxPortal>
    </ComboboxRoot>
    <span v-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
  </div>
</template>

<style>
.ui-combobox {
  width: 100%;
  max-width: 380px;
}

.ui-combobox__anchor {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
}

.ui-combobox__anchor:focus-within {
  outline: 2px solid var(--accent);
  border-color: transparent;
}

.ui-combobox__input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.ui-combobox__input::placeholder {
  color: var(--subtle);
}

.ui-combobox__trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--subtle);
  cursor: pointer;
}

.ui-combobox__list {
  width: var(--reka-combobox-trigger-width);
  max-height: min(320px, var(--reka-combobox-content-available-height));
  overflow-y: auto;
}

.ui-combobox__empty {
  padding: 8px;
  font-size: 13px;
  color: var(--muted);
}

.ui-combobox__box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  color: var(--on-accent);
}

.ui-option[data-state="checked"] .ui-combobox__box {
  border-color: var(--accent);
  background: var(--accent);
}

.ui-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 28px;
}

.ui-tags__tools {
  display: inline-flex;
  gap: 12px;
  margin-left: auto;
}

.ui-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 2px 0 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--raised);
  font-size: 12px;
}

.ui-tag-chip__remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.ui-tag-chip__remove:hover {
  background: var(--hover);
  color: var(--text);
}

.ui-link-button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.ui-link-button:hover {
  color: var(--accent-text);
}

.ui-link-button:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
