<script setup lang="ts">
// The context every component of the kit needs, once around the whole interface: the language and the texts that
// Reka UI says by itself (kit.reka in src/i18n), the delay of tooltips, and the place of toasts.
import { ConfigProvider, ToastProvider, TooltipProvider } from "reka-ui";
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import { toastManager } from "./toast.js";
import UiToaster from "./UiToaster.vue";

const { t, locale } = useTexts();
const translations = computed(() => ({
  calendarLabel: t("kit.reka.calendarLabel"),
  calendarPrev: t("kit.reka.calendarPrev"),
  calendarNext: t("kit.reka.calendarNext"),
  comboboxTrigger: t("kit.reka.comboboxTrigger"),
  dateFieldDay: t("kit.reka.dateFieldDay"),
  dateFieldMonth: t("kit.reka.dateFieldMonth"),
  dateFieldYear: t("kit.reka.dateFieldYear"),
  dateFieldHour: t("kit.reka.dateFieldHour"),
  dateFieldMinute: t("kit.reka.dateFieldMinute"),
  dateFieldSecond: t("kit.reka.dateFieldSecond"),
  dateFieldDayPeriod: t("kit.reka.dateFieldDayPeriod"),
  dateFieldTimeZoneName: t("kit.reka.dateFieldTimeZoneName"),
  dateFieldEmpty: t("kit.reka.dateFieldEmpty"),
  numberFieldRoleDescription: t("kit.reka.numberFieldRoleDescription"),
  numberFieldDecrement: t("kit.reka.numberFieldDecrement"),
  numberFieldIncrement: t("kit.reka.numberFieldIncrement"),
  toastLabel: t("kit.reka.toastLabel"),
  // Reka UI puts the hotkey in place of {hotkey}, which vue-i18n would read as one of its own values.
  toastViewportLabel: t("kit.reka.toastViewportLabel", { hotkey: "{hotkey}" }),
}));
</script>

<template>
  <ConfigProvider :locale="locale" :translations="translations">
    <TooltipProvider :delay-duration="300">
      <ToastProvider :toast-manager="toastManager" :limit="1" :label="t('kit.reka.toastLabel')">
        <slot />
        <UiToaster />
      </ToastProvider>
    </TooltipProvider>
  </ConfigProvider>
</template>
