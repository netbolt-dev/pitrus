<script setup lang="ts">
// Where an administrator provides the master key: its file, or its text pasted. Neither field is bound to Vue's
// state: the text is read when the form is sent, and both are emptied at once. `fileOnly` takes the file alone, for
// the proof of the first visit that the file just downloaded was kept: there is no text to paste there.
import { useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import { type FieldApi, type FileDropApi, UiFileDrop, UiTextField } from "../kit/index.js";
import type { MasterKeyInputApi } from "./exposed.js";

const props = withDefaults(defineProps<{ name: string; fileOnly?: boolean }>(), { fileOnly: false });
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
    v-if="!fileOnly"
    ref="pasted"
    :label="t('masterKeyInput.pasteLabel')"
    multiline
    mono
    :rows="3"
    autocomplete="off"
    :name="`${props.name}-text`"
  />
</template>
