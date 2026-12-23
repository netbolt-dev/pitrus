<script setup lang="ts">
// The frame of a field: its label above, always visible; its hint below; after sending, the error takes the place of
// the hint and says what to do. `note` is a word after the label, set apart, such as "optional": the screen gives it,
// in the gender of the label in its language. Patterns: GOV.UK Text input, NN/g. The control is the default slot,
// which receives the ids to set on it.
import { computed, useId } from "vue";

const props = withDefaults(
  defineProps<{
    label: string;
    hint?: string | undefined;
    error?: string | undefined;
    note?: string | undefined;
    hideLabel?: boolean;
    labelFor?: boolean;
  }>(),
  { hint: undefined, error: undefined, note: undefined, labelFor: true },
);
const id = useId();
const hintId = `${id}-hint`;
const labelId = `${id}-label`;
const describedby = computed(() => ((props.error ?? props.hint) === undefined ? undefined : hintId));
</script>

<template>
  <div class="ui-field">
    <label v-if="labelFor" :id="labelId" :for="id" :class="['ui-field__label', { 'visually-hidden': hideLabel }]"
      >{{ label }}<span v-if="note" class="ui-field__note"> · {{ note }}</span></label
    >
    <span v-else :id="labelId" :class="['ui-field__label', { 'visually-hidden': hideLabel }]"
      >{{ label }}<span v-if="note" class="ui-field__note"> · {{ note }}</span></span
    >
    <slot :id="id" :label-id="labelId" :describedby="describedby" :invalid="error !== undefined" />
    <span v-if="error" :id="hintId" class="ui-field__error">{{ error }}</span>
    <span v-else-if="hint" :id="hintId" class="ui-field__hint">{{ hint }}</span>
  </div>
</template>

<style>
.ui-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ui-field__label {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
}

.ui-field__note {
  font-weight: 400;
  color: var(--muted);
}

.ui-field__hint,
.ui-field__error {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-field__error {
  color: var(--err);
}

.ui-input {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  color: var(--text);
  font: inherit;
  font-size: 13px;
}

.ui-input::placeholder {
  color: var(--subtle);
}

.ui-input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 0;
  border-color: transparent;
}

.ui-input[aria-invalid="true"] {
  border-color: var(--err);
}

.ui-input[readonly] {
  color: var(--muted);
}

textarea.ui-input {
  height: auto;
  padding: 8px 12px;
  resize: vertical;
}
</style>
