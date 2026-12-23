<script setup lang="ts">
// File. Rule: dropping, choosing or pasting lead to the same result; the name of the file received shows. The screen
// reads the text of the file with read() when it sends the form, then empties the field with clear(). A paste goes
// next to it, as a UiTextField. Patterns: GOV.UK File upload.
import { ref, useId, useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import type { FileDropApi } from "./exposed.js";
import UiIcon from "./UiIcon.vue";

defineOptions({ inheritAttrs: false });
withDefaults(defineProps<{ label: string; accept?: string | undefined; hint?: string | undefined }>(), {
  accept: undefined,
  hint: undefined,
});
const emit = defineEmits<{ change: [file: File | undefined] }>();
const { t } = useTexts();
const id = useId();
const input = useTemplateRef<HTMLInputElement>("input");
const name = ref<string>();
const over = ref(false);

function changed(): void {
  const file = input.value?.files?.[0];
  name.value = file?.name;
  emit("change", file);
}

function dropped(event: DragEvent): void {
  over.value = false;
  const files = event.dataTransfer?.files;
  if (files !== undefined && files.length > 0 && input.value !== null) {
    input.value.files = files;
    changed();
  }
}

defineExpose({
  read: async () => {
    const file = input.value?.files?.[0];
    return file === undefined ? undefined : await file.text();
  },
  clear: () => {
    if (input.value !== null) {
      input.value.value = "";
    }
    name.value = undefined;
  },
} satisfies FileDropApi);
</script>

<template>
  <div class="ui-field">
    <span :id="`${id}-label`" class="ui-field__label">{{ label }}</span>
    <div
      :class="['ui-drop', { 'ui-drop--over': over }]"
      @dragover.prevent="over = true"
      @dragleave="over = false"
      @drop.prevent="dropped"
    >
      <UiIcon name="upload" :size="18" class="subtle" />
      <span class="small">
        {{ t("kit.fileDrop") }}
        <label :for="id" class="ui-drop__choose">{{ t("kit.fileChoose") }}</label>
      </span>
      <span v-if="name" class="ui-field__hint mono" role="status">{{ t("kit.fileReceived", { name }) }}</span>
      <span v-else-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
      <input
        :id="id"
        ref="input"
        class="visually-hidden"
        type="file"
        :accept="accept"
        :aria-labelledby="`${id}-label`"
        :aria-describedby="hint ? `${id}-hint` : undefined"
        v-bind="$attrs"
        @change="changed"
      />
    </div>
  </div>
</template>

<style>
.ui-drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 100%;
  max-width: 420px;
  padding: 20px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  text-align: center;
}

.ui-drop--over {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

.ui-drop:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.ui-drop__choose {
  color: var(--accent-text);
  text-decoration: underline;
  cursor: pointer;
}

.ui-drop__choose:hover {
  color: var(--accent-hover);
}
</style>
