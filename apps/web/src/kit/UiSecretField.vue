<script setup lang="ts">
// Secret. Rule: a secret is never shown again once saved: the empty field keeps the old one (kept), which the field
// says. "Show" reveals only what was just typed. The value is never bound to the state of the screen, which developer
// tools show: the screen reads it with read() when it sends the form, then empties it with clear().
// Patterns: GOV.UK Password input.
import { ref, useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import type { FieldApi } from "./exposed.js";
import UiField from "./UiField.vue";

defineOptions({ inheritAttrs: false });
withDefaults(
  defineProps<{
    label: string;
    hint?: string | undefined;
    error?: string | undefined;
    note?: string | undefined;
    kept?: boolean;
    autocomplete?: string;
    required?: boolean;
    mono?: boolean;
  }>(),
  { hint: undefined, error: undefined, note: undefined, autocomplete: "off" },
);
const { t } = useTexts();
const input = useTemplateRef<HTMLInputElement>("input");
const shown = ref(false);

defineExpose({
  read: () => input.value?.value ?? "",
  clear: () => {
    if (input.value !== null) {
      input.value.value = "";
    }
    shown.value = false;
  },
  focus: () => input.value?.focus(),
} satisfies FieldApi);
</script>

<template>
  <UiField v-slot="{ id, describedby, invalid }" :label="label" :hint="hint" :error="error" :note="note">
    <div class="ui-secret">
      <input
        :id="id"
        ref="input"
        :class="['ui-input', 'ui-secret__input', { mono }]"
        :type="shown ? 'text' : 'password'"
        :autocomplete="autocomplete"
        spellcheck="false"
        :required="required"
        :placeholder="kept ? t('kit.secretKept') : undefined"
        :aria-describedby="describedby"
        :aria-invalid="invalid ? 'true' : undefined"
        v-bind="$attrs"
      />
      <button
        type="button"
        class="ui-secret__toggle"
        :aria-controls="id"
        :aria-pressed="shown ? 'true' : 'false'"
        @click="shown = !shown"
      >
        {{ t("kit.show") }}
      </button>
    </div>
  </UiField>
</template>

<style>
.ui-secret {
  position: relative;
  width: 100%;
}

.ui-secret__input {
  padding-right: 76px;
}

.ui-secret__toggle {
  position: absolute;
  top: 4px;
  right: 4px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.ui-secret__toggle:hover {
  color: var(--text);
  background: var(--hover);
}

.ui-secret__toggle[aria-pressed="true"] {
  color: var(--text);
}
</style>
