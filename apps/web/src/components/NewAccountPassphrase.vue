<script setup lang="ts">
// The passphrase of a new account whose passkey opens no key on this device, asked for in place, with the reason: the
// passkey still signs in, and the passphrase opens the keys (docs/adr/0011). First page of a visit.
import { ref, useTemplateRef } from "vue";

import type { ErrorCode } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { UiBanner, UiButton, UiDisclosure } from "../kit/index.js";
import { errorCode } from "../passkeys.js";
import ErrorMessage from "./ErrorMessage.vue";
import type { PassphraseFieldsApi } from "./exposed.js";
import PassphraseFields from "./PassphraseFields.vue";

const props = defineProps<{ protect: (passphrase: string) => Promise<void> }>();
const { t } = useTexts();
const fields = useTemplateRef<PassphraseFieldsApi>("fields");
const ready = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await props.protect(fields.value?.read() ?? "");
    fields.value?.clear();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="form" data-testid="new-account-passphrase" @submit.prevent="submit">
    <UiBanner tone="info" announce>{{ t("keySetup.noPrf") }}</UiBanner>
    <PassphraseFields ref="fields" name="new-account" @ready="ready = $event" />
    <p class="muted small">{{ t("keySetup.passphraseWarning") }}</p>
    <UiDisclosure :label="t('keySetup.chooseWell')">
      <p class="muted small">{{ t("keySetup.passphraseHint") }}</p>
    </UiDisclosure>
    <ErrorMessage :code="error" />
    <UiButton type="submit" variant="primary" :loading="busy" :disabled="!ready" class="wide">
      {{ t("keySetup.passphraseSubmit") }}
    </UiButton>
  </form>
</template>

<style scoped>
.wide {
  width: 100%;
  justify-content: center;
}
</style>
