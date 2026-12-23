<script setup lang="ts">
// The passphrase an unlock asks for when no passkey opens the account key (keys/passphrase-prompt.ts). The field is
// not bound to Vue's state: its value goes to the unlock, and the field is emptied at once.
import { computed, useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiButton, UiDialog, UiSecretField } from "../kit/index.js";
import { answerPassphrase, cancelPassphrase, passphrasePrompt } from "../keys/passphrase-prompt.js";
import ErrorMessage from "./ErrorMessage.vue";

const { t } = useTexts();
const input = useTemplateRef<FieldApi>("input");
const open = computed({
  get: () => passphrasePrompt.open,
  set: (value: boolean) => {
    if (!value) {
      cancelPassphrase();
    }
  },
});

function submit(): void {
  const passphrase = input.value?.read() ?? "";
  input.value?.clear();
  answerPassphrase(passphrase);
}
</script>

<template>
  <UiDialog v-model:open="open" :title="t('unlock.title')" :description="t('unlock.intro')">
    <form class="form" @submit.prevent="submit">
      <UiSecretField ref="input" :label="t('unlock.label')" autocomplete="current-password" required />
      <ErrorMessage :code="passphrasePrompt.error" />
      <div class="ui-dialog__actions">
        <UiButton variant="ghost" :disabled="passphrasePrompt.busy" @click="cancelPassphrase">
          {{ t("unlock.cancel") }}
        </UiButton>
        <UiButton type="submit" variant="primary" :loading="passphrasePrompt.busy">{{ t("unlock.submit") }}</UiButton>
      </div>
    </form>
  </UiDialog>
</template>
