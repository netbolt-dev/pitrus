<script setup lang="ts">
// Where an administrator provides the master key: its file, or its text pasted. Neither field is bound to Vue's
// state: the text is read when the form is sent, and both are emptied at once.
import { useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import { type FieldApi, type FileDropApi, UiFileDrop, UiTextField } from "../kit/index.js";
import type { MasterKeyInputApi } from "./exposed.js";

const props = defineProps<{ name: string }>();
const { t } = useTexts();
const file = useTemplateRef<FileDropApi>("file");
const pasted = useTemplateRef<FieldApi>("pasted");

/** The text of the file chosen, or else the text pasted. */
async function read(): Promise<string> {
  return (await file.value?.read()) ?? pasted.value?.read() ?? "";
}

function clear(): void {
  file.value?.clear();
  pasted.value?.clear();
}

defineExpose({ read, clear } satisfies MasterKeyInputApi);
</script>

<template>
  <UiFileDrop
    ref="file"
    :label="t('masterKeyInput.fileLabel')"
    accept=".txt,.key,text/plain"
    :name="`${props.name}-file`"
  />
  <UiTextField
    ref="pasted"
    :label="t('masterKeyInput.pasteLabel')"
    multiline
    mono
    :rows="3"
    autocomplete="off"
    :name="`${props.name}-text`"
  />
</template>
