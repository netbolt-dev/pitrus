<script setup lang="ts">
// The alert channel (architecture, section 3.6). Its address is a secret: read from its input, never kept in Vue's
// state, and never sent back by the server.
import { ref, useTemplateRef } from "vue";

import { type AlertFormat, api, type ErrorCode, type Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, UiButton, UiSection } from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import ErrorMessage from "../ErrorMessage.vue";
import AlertFields from "./AlertFields.vue";

const props = defineProps<{ settings: Settings }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const format = ref<AlertFormat>(props.settings.alertChannel?.format ?? "discord");
const url = useTemplateRef<FieldApi>("url");
const busy = ref(false);
const error = ref<ErrorCode>();
const saved = ref(false);

async function save(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  saved.value = false;
  const address = url.value?.read() ?? "";
  try {
    await api.setAlertChannel(
      { format: format.value, ...(address === "" ? {} : { url: address }) },
      await confirmation("alerts"),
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
      <AlertFields ref="url" v-model="format" :kept="props.settings.alertChannel !== null" />
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("settings.saveAlert") }}</UiButton>
        <span v-if="saved" class="subtle small" role="status">{{ t("settings.saved") }}</span>
      </div>
    </form>
  </UiSection>
</template>
