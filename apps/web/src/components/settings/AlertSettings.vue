<script setup lang="ts">
// The alert channel (architecture, section 3.6). Its address is a secret: read from its input, never kept in Vue's
// state, and never sent back by the server.
import { computed, ref, useTemplateRef } from "vue";

import { type AlertFormat, api, type ErrorCode, type Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, type RadioOption, UiButton, UiRadioGroup, UiSecretField, UiSection } from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import ErrorMessage from "../ErrorMessage.vue";

const props = defineProps<{ settings: Settings }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const format = ref<AlertFormat>(props.settings.alertChannel?.format ?? "discord");
const url = useTemplateRef<FieldApi>("url");
const busy = ref(false);
const error = ref<ErrorCode>();
const saved = ref(false);
const FORMATS = [
  ["discord", "settings.formatDiscord"],
  ["slack", "settings.formatSlack"],
  ["json", "settings.formatJson"],
] as const;
const formats = computed<RadioOption<AlertFormat>[]>(() =>
  FORMATS.map(([value, label]) => ({ value, label: t(label) })),
);

async function save(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  saved.value = false;
  const address = url.value?.read().trim() ?? "";
  try {
    await api.setAlertChannel(
      { format: format.value, ...(address === "" ? {} : { url: address }) },
      await confirmation(),
    );
    url.value?.clear();
    saved.value = true;
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSection id="alerts" :title="t('settings.alertTitle')" :description="t('settings.alertIntro')">
    <form class="form" @submit.prevent="save">
      <UiRadioGroup v-model="format" :label="t('settings.format')" :options="formats" orientation="horizontal" />
      <UiSecretField
        ref="url"
        :label="t('settings.url')"
        :hint="props.settings.alertChannel ? t('settings.urlSet') : t('settings.urlHint')"
        :kept="props.settings.alertChannel !== null"
        :required="!props.settings.alertChannel"
        mono
      />
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("settings.saveAlert") }}</UiButton>
        <span v-if="saved" class="subtle small" role="status">{{ t("settings.saved") }}</span>
      </div>
    </form>
  </UiSection>
</template>
