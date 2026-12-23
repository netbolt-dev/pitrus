<script setup lang="ts">
// The language of the interface, chosen at the top of every page, or in the menu of a phone (`wide`), and kept on
// this device.
import { computed } from "vue";

import { LOCALES, setLocale, useTexts } from "../i18n/index.js";
import { type ChoiceOption, UiLanguageMenu } from "../kit/index.js";

withDefaults(defineProps<{ wide?: boolean }>(), { wide: false });
const { t, locale } = useTexts();
const options = computed<ChoiceOption[]>(() =>
  LOCALES.map((option) => ({ value: option, label: t(`language.${option}`), lang: option })),
);
const current = computed({
  get: () => locale.value,
  set: (value: string) => {
    const chosen = LOCALES.find((option) => option === value);
    if (chosen !== undefined) {
      setLocale(chosen);
    }
  },
});
</script>

<template>
  <UiLanguageMenu v-model="current" :label="t('language.label')" :options="options" :wide="wide" />
</template>
