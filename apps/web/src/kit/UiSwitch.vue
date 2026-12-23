<script setup lang="ts">
// Switch. Rule: its effect is immediate, without a Save button; the hint confirms what is now true. A choice that
// waits for a form to be sent is a checkbox (UiCheckbox). Patterns: NN/g Toggle switch, Primer ToggleSwitch,
// WAI-ARIA APG Switch.
import { SwitchRoot, SwitchThumb } from "reka-ui";
import { useId } from "vue";

withDefaults(defineProps<{ label: string; hint?: string | undefined; disabled?: boolean }>(), { hint: undefined });
const model = defineModel<boolean>({ default: false });
const id = useId();
</script>

<template>
  <div class="ui-switch">
    <span class="ui-switch__text">
      <label :id="`${id}-label`" :for="id" class="ui-switch__label">{{ label }}</label>
      <span v-if="hint" :id="`${id}-hint`" class="ui-field__hint" aria-live="polite">{{ hint }}</span>
    </span>
    <SwitchRoot
      :id="id"
      v-model="model"
      class="ui-switch__track"
      :disabled="disabled"
      :aria-labelledby="`${id}-label`"
      :aria-describedby="hint ? `${id}-hint` : undefined"
    >
      <SwitchThumb class="ui-switch__thumb" />
    </SwitchRoot>
  </div>
</template>

<style>
.ui-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  width: 100%;
  max-width: 420px;
  padding: 12px 0;
}

.ui-switch__text {
  display: flex;
  flex-direction: column;
}

.ui-switch__label {
  font-weight: 500;
  cursor: pointer;
}

.ui-switch__track {
  flex: none;
  display: inline-flex;
  width: 34px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: 999px;
  background: var(--line-strong);
  cursor: pointer;
}

.ui-switch__track[data-state="checked"] {
  background: var(--accent);
}

.ui-switch__thumb {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 2px rgb(0 0 0 / 30%);
  transition: transform 0.12s;
}

.ui-switch__thumb[data-state="checked"] {
  transform: translateX(14px);
}
</style>
