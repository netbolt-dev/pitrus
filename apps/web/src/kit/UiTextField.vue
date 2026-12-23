<script setup lang="ts">
// Text field. Rule: the label above, always visible; the hint below; after sending, the error takes the place of the
// hint and says what to do. Data (addresses, identifiers) in a fixed pitch (mono). With v-model, the value lives in
// the state of the screen; without it, the field keeps its value to itself and the screen reads it with read(), for a
// text that must not stay in memory. Other attributes (name, autocomplete, inputmode, data-testid) go to the input.
// Patterns: GOV.UK Text input, NN/g.
import { useTemplateRef } from "vue";

import type { FieldApi } from "./exposed.js";
import UiField from "./UiField.vue";

defineOptions({ inheritAttrs: false });
withDefaults(
  defineProps<{
    label: string;
    hint?: string | undefined;
    error?: string | undefined;
    note?: string | undefined;
    type?: "text" | "url" | "email" | "search";
    mono?: boolean;
    multiline?: boolean;
    rows?: number;
    hideLabel?: boolean;
  }>(),
  { hint: undefined, error: undefined, note: undefined, type: "text", rows: 3 },
);
const model = defineModel<string | undefined>();
const input = useTemplateRef<HTMLInputElement | HTMLTextAreaElement>("input");

defineExpose({
  read: () => input.value?.value ?? "",
  clear: () => {
    if (input.value !== null) {
      input.value.value = "";
    }
    if (model.value !== undefined) {
      model.value = "";
    }
  },
  focus: () => input.value?.focus(),
} satisfies FieldApi);

function onInput(event: Event): void {
  if (model.value !== undefined) {
    model.value = (event.target as HTMLInputElement).value;
  }
}
</script>

<template>
  <UiField
    v-slot="{ id, describedby, invalid }"
    :label="label"
    :hint="hint"
    :error="error"
    :note="note"
    :hide-label="hideLabel"
  >
    <textarea
      v-if="multiline"
      :id="id"
      ref="input"
      :class="['ui-input', { mono }]"
      :rows="rows"
      :value="model"
      spellcheck="false"
      :aria-describedby="describedby"
      :aria-invalid="invalid ? 'true' : undefined"
      v-bind="$attrs"
      @input="onInput"
    />
    <input
      v-else
      :id="id"
      ref="input"
      :class="['ui-input', { mono }]"
      :type="type"
      :value="model"
      :spellcheck="mono ? 'false' : undefined"
      :aria-describedby="describedby"
      :aria-invalid="invalid ? 'true' : undefined"
      v-bind="$attrs"
      @input="onInput"
    />
  </UiField>
</template>
