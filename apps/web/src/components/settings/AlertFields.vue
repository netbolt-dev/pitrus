<script setup lang="ts">
// The alert channel: its format and its address, a secret read from its input by the form that sends it, and never
// kept in Vue's state. In the settings, and in the last page of the first visit.
import { computed, useTemplateRef } from "vue";

import type { AlertFormat } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, type RadioOption, UiRadioGroup, UiSecretField } from "../../kit/index.js";

withDefaults(defineProps<{ kept?: boolean; optional?: boolean }>(), { kept: false, optional: false });
const format = defineModel<AlertFormat>({ required: true });
const { t } = useTexts();
const url = useTemplateRef<FieldApi>("url");
const FORMATS = [
  ["discord", "settings.formatDiscord"],
  ["slack", "settings.formatSlack"],
  ["json", "settings.formatJson"],
] as const;
const formats = computed<RadioOption<AlertFormat>[]>(() =>
  FORMATS.map(([value, label]) => ({ value, label: t(label) })),
);
defineExpose({
  read: () => url.value?.read().trim() ?? "",
  clear: () => url.value?.clear(),
  focus: () => url.value?.focus(),
} satisfies FieldApi);
</script>

<template>
  <UiRadioGroup v-model="format" :label="t('settings.format')" :options="formats" orientation="horizontal" />
  <UiSecretField
    ref="url"
    :label="t('settings.url')"
    :hint="kept ? t('settings.urlSet') : t('settings.urlHint')"
    :kept="kept"
    :required="!kept && !optional"
    mono
  />
</template>
