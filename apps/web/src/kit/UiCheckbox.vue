<script setup lang="ts">
// Checkbox. Rule: for an agreement, or for several choices in a form, applied when the form is sent. A choice that
// applies at once is a switch (UiSwitch). Patterns: WAI-ARIA APG Checkbox, NN/g.
import { CheckboxIndicator, CheckboxRoot } from "reka-ui";
import { useId } from "vue";

import UiIcon from "./UiIcon.vue";

withDefaults(defineProps<{ label: string; hint?: string | undefined; disabled?: boolean }>(), { hint: undefined });
const model = defineModel<boolean>({ default: false });
const id = useId();
</script>

<template>
  <div class="ui-check">
    <CheckboxRoot
      :id="id"
      v-model="model"
      class="ui-check__box"
      :disabled="disabled"
      :aria-labelledby="`${id}-label`"
      :aria-describedby="hint ? `${id}-hint` : undefined"
    >
      <CheckboxIndicator class="ui-check__indicator">
        <UiIcon name="check" :size="12" />
      </CheckboxIndicator>
    </CheckboxRoot>
    <span class="ui-check__text">
      <label :id="`${id}-label`" :for="id" class="ui-check__label">{{ label }}</label>
      <span v-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
    </span>
  </div>
</template>

<style>
.ui-check {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.ui-check__box {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-top: 3px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--on-accent);
  cursor: pointer;
}

.ui-check__box[data-state="checked"] {
  border-color: var(--accent);
  background: var(--accent);
}

.ui-check__box:disabled {
  opacity: 0.45;
  cursor: default;
}

.ui-check__indicator {
  display: inline-flex;
}

.ui-check__indicator .ui-icon {
  stroke-width: 3;
}

.ui-check__text {
  display: flex;
  flex-direction: column;
}

.ui-check__label {
  cursor: pointer;
}
</style>
