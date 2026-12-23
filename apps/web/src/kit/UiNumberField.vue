<script setup lang="ts">
// Number. Rule: a count with its unit (days, GiB), typed or moved with the arrows up and down and the two buttons,
// within its bounds; the unit is written after the field, never inside the label alone. A number that is a name
// (a port, a code, an identifier) is text: UiTextField. Patterns: WAI-ARIA APG Spinbutton, GOV.UK Text input
// (numbers), React Aria NumberField.
import { NumberFieldDecrement, NumberFieldIncrement, NumberFieldInput, NumberFieldRoot } from "reka-ui";
import { useId } from "vue";

import { defined } from "./defined.js";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    unit?: string | undefined;
    hint?: string | undefined;
    error?: string | undefined;
    min?: number | undefined;
    max?: number | undefined;
    step?: number;
    disabled?: boolean;
  }>(),
  { unit: undefined, hint: undefined, error: undefined, min: undefined, max: undefined, step: 1 },
);
const model = defineModel<number | undefined>();
const id = useId();

function update(value: number | null | undefined): void {
  model.value = value === null || value === undefined || Number.isNaN(value) ? undefined : value;
}

const described = () =>
  [props.unit ? `${id}-unit` : "", props.error || props.hint ? `${id}-hint` : ""].filter(Boolean).join(" ") ||
  undefined;
</script>

<template>
  <div class="ui-field">
    <label :for="`${id}-input`" class="ui-field__label">{{ label }}</label>
    <div class="ui-number">
      <NumberFieldRoot
        :model-value="model ?? null"
        class="ui-number__root"
        v-bind="defined({ min: props.min, max: props.max })"
        :step="step"
        :disabled="disabled"
        @update:model-value="update"
      >
        <NumberFieldDecrement class="ui-icon-button ui-icon-button--sm">
          <UiIcon name="minus" :size="14" />
        </NumberFieldDecrement>
        <NumberFieldInput
          :id="`${id}-input`"
          class="ui-number__input mono"
          :aria-describedby="described()"
          :aria-invalid="error ? 'true' : undefined"
        />
        <NumberFieldIncrement class="ui-icon-button ui-icon-button--sm">
          <UiIcon name="plus" :size="14" />
        </NumberFieldIncrement>
      </NumberFieldRoot>
      <span v-if="unit" :id="`${id}-unit`" class="ui-number__unit">{{ unit }}</span>
    </div>
    <span v-if="error" :id="`${id}-hint`" class="ui-field__error">{{ error }}</span>
    <span v-else-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
  </div>
</template>

<style>
.ui-number {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ui-number__root {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 36px;
  padding: 0 4px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
}

.ui-number__root:has([aria-invalid="true"]) {
  border-color: var(--err);
}

.ui-number__root:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.ui-number__input {
  width: 8ch;
  height: 100%;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  text-align: center;
  outline: none;
}

.ui-number__unit {
  font-size: 13px;
  color: var(--muted);
}
</style>
