<script setup lang="ts">
// The button that switches between the dark and the light theme (theme.ts). Each screen exists in both.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import { setTheme, theme } from "./theme.js";
import UiIconButton from "./UiIconButton.vue";

const { t } = useTexts();
const label = computed(() => (theme.value === "dark" ? t("kit.themeToLight") : t("kit.themeToDark")));
</script>

<template>
  <UiIconButton
    :label="label"
    :icon="theme === 'dark' ? 'sun' : 'moon'"
    size="sm"
    @click="setTheme(theme === 'dark' ? 'light' : 'dark')"
  />
</template>
