<script setup lang="ts" generic="T extends string | boolean">
// Radio buttons. Rule: one answer among six options at most, all visible. Beyond six, a select (UiSelect); beyond a
// dozen, a searchable list (UiCombobox). "cards" when each option needs a sentence to be chosen well.
// Patterns: NN/g, CXL, WAI-ARIA APG Radio Group.
import { RadioGroupIndicator, RadioGroupItem, RadioGroupRoot } from "reka-ui";
import { computed, useId } from "vue";

import type { RadioOption } from "./types.js";
import { warnOverLimit } from "./usage.js";

const props = withDefaults(
  defineProps<{
    label: string;
    options: RadioOption<T>[];
    variant?: "plain" | "cards";
    orientation?: "vertical" | "horizontal";
    disabled?: boolean;
    /** The label is read by assistive technologies only, when a title above already says it. */
    hideLabel?: boolean;
  }>(),
  { variant: "plain", orientation: "vertical" },
);
const model = defineModel<T>({ required: true });
// Reka UI takes strings: a value is passed as its text, and found again among the options.
const value = computed({
  get: () => String(model.value),
  set: (text: string) => {
    const option = props.options.find((candidate) => String(candidate.value) === text);
    if (option !== undefined) {
      model.value = option.value;
    }
  },
});
const id = useId();
/** What a screen reader says after the label: the word at the right, then the sentence. */
function described(option: RadioOption<T>, index: number): string | undefined {
  const parts = [option.aside ? "aside" : "", option.hint ? "hint" : ""].filter(Boolean);
  return parts.length === 0 ? undefined : parts.map((part) => `${id}-${String(index)}-${part}`).join(" ");
}
warnOverLimit("UiRadioGroup", () => props.options.length, 6, "UiSelect");
</script>

<template>
  <div class="ui-radios">
    <span :id="`${id}-label`" :class="['ui-field__label', { 'visually-hidden': hideLabel }]">{{ label }}</span>
    <RadioGroupRoot
      v-model="value"
      :class="['ui-radios__list', `ui-radios__list--${orientation}`, `ui-radios__list--${variant}`]"
      :orientation="orientation"
      :disabled="disabled"
      :aria-labelledby="`${id}-label`"
    >
      <div
        v-for="(option, index) in options"
        :key="String(option.value)"
        :class="['ui-radio', `ui-radio--${variant}`, { 'ui-radio--on': option.value === model }]"
      >
        <RadioGroupItem
          :id="`${id}-${index}`"
          :value="String(option.value)"
          class="ui-radio__dot"
          :aria-labelledby="`${id}-${index}-label`"
          :aria-describedby="described(option, index)"
        >
          <RadioGroupIndicator class="ui-radio__indicator" />
        </RadioGroupItem>
        <span class="ui-radio__text">
          <label :id="`${id}-${index}-label`" :for="`${id}-${index}`" class="ui-radio__label">
            {{ option.label }}
            <span v-if="option.note" class="ui-radio__note">· {{ option.note }}</span>
          </label>
          <span v-if="option.hint" :id="`${id}-${index}-hint`" class="ui-radio__hint">{{ option.hint }}</span>
        </span>
        <span
          v-if="option.aside"
          :id="`${id}-${index}-aside`"
          :class="['ui-radio__aside', { 'ui-radio__aside--err': option.aside.tone === 'err' }]"
          >{{ option.aside.text }}</span
        >
      </div>
    </RadioGroupRoot>
  </div>
</template>

<style>
.ui-radios {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.ui-radios__list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ui-radios__list--horizontal {
  flex-flow: row wrap;
  gap: 8px 20px;
}

.ui-radios__list--cards {
  gap: 8px;
}

.ui-radio {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.ui-radio--cards {
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}

.ui-radio--cards.ui-radio--on {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

.ui-radio__dot {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-top: 3px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
}

.ui-radio__dot[data-state="checked"] {
  border: 5px solid var(--accent);
}

/* Above the card's clickable area, so that the dot takes its own click. */
.ui-radio--cards .ui-radio__dot {
  position: relative;
  z-index: 1;
}

.ui-radio__dot:disabled {
  opacity: 0.45;
}

.ui-radio__text {
  display: flex;
  flex-direction: column;
}

.ui-radio__label {
  cursor: pointer;
}

.ui-radio--cards .ui-radio__label {
  font-weight: 500;
}

/* A card is chosen by a click anywhere on it. */
.ui-radio--cards .ui-radio__label::after {
  content: "";
  position: absolute;
  inset: 0;
}

.ui-radio__note {
  font-size: 12px;
  font-weight: 400;
  color: var(--muted);
}

.ui-radio__text {
  flex: 1;
  min-width: 0;
}

.ui-radio__aside {
  flex: none;
  font-size: 13px;
  line-height: 22px;
  color: var(--muted);
}

.ui-radio__aside--err {
  color: var(--err);
}

.ui-radio__hint {
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}
</style>
