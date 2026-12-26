<script setup lang="ts">
// "Confirm it is you" (keys/confirm-prompt.ts): asked before a change, of an account that has a password. The fields
// are not bound to Vue's state: they are read when the form is sent, and go with the window. A wrong code leaves the
// password typed, since only the code is typed again.
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";

import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiButton, UiDialog, UiSecretField, UiTextField } from "../kit/index.js";
import { answerConfirmation, cancelConfirmation, confirmPrompt } from "../keys/confirm-prompt.js";
import ErrorMessage from "./ErrorMessage.vue";

const { t } = useTexts();
const password = useTemplateRef<FieldApi>("password");
const code = useTemplateRef<FieldApi>("code");
const way = ref<"passkey" | "password">("password");
const question = computed(() => confirmPrompt.question);
const open = computed({
  get: () => question.value !== undefined,
  set: (value: boolean) => {
    if (!value) cancelConfirmation();
  },
});
const description = computed(() => {
  const subject = question.value?.subject;
  return `${t(subject === undefined ? "confirm.general" : `confirm.subjects.${subject}`)} ${t("confirm.why")}`;
});

watch(question, (asked) => {
  if (asked !== undefined) way.value = asked.first;
});
watch(
  () => confirmPrompt.error,
  async (error) => {
    if (error === undefined || way.value !== "password") return;
    code.value?.clear();
    // The fields are disabled while the answer is checked: they take the focus once it came.
    await nextTick();
    (error === "totp_refused" || error === "totp_used" ? code.value : password.value)?.focus();
  },
);

async function change(to: "passkey" | "password"): Promise<void> {
  way.value = to;
  confirmPrompt.error = undefined;
  await nextTick();
  if (to === "password") password.value?.focus();
}

function submit(): void {
  if (way.value === "passkey") {
    answerConfirmation({ way: "passkey" });
    return;
  }
  const typed = password.value?.read() ?? "";
  const digits = code.value?.read();
  answerConfirmation({ way: "password", password: typed, ...(digits === undefined ? {} : { code: digits }) });
}
/** The other way to confirm, for an account that has both. */
const other = computed(() =>
  way.value === "password"
    ? ({ way: "passkey", label: t("confirm.withPasskey"), icon: "key" } as const)
    : ({ way: "password", label: t("confirm.withPassword"), icon: undefined } as const),
);
</script>

<template>
  <UiDialog v-model:open="open" :title="t('confirm.title')" :description="description">
    <form class="form" data-testid="confirm-window" @submit.prevent="submit">
      <template v-if="way === 'password'">
        <UiSecretField
          ref="password"
          :label="t('confirm.password')"
          name="current-password"
          autocomplete="current-password"
          required
          :readonly="confirmPrompt.busy"
        />
        <UiTextField
          v-if="question?.totp"
          ref="code"
          :label="t('confirm.code')"
          :hint="t('confirm.codeHint')"
          name="one-time-code"
          autocomplete="one-time-code"
          inputmode="numeric"
          mono
          required
          :readonly="confirmPrompt.busy"
        />
      </template>
      <p v-else class="small muted">{{ t("confirm.passkeyHint") }}</p>
      <ErrorMessage :code="confirmPrompt.error" />
      <UiButton
        v-if="question?.passkey"
        variant="ghost"
        size="sm"
        class="confirm__other"
        :icon="other.icon"
        :disabled="confirmPrompt.busy"
        @click="change(other.way)"
      >
        {{ other.label }}
      </UiButton>
      <div class="ui-dialog__actions">
        <UiButton variant="ghost" @click="cancelConfirmation">{{ t("confirm.cancel") }}</UiButton>
        <UiButton type="submit" variant="primary" :loading="confirmPrompt.busy">{{ t("confirm.submit") }}</UiButton>
      </div>
    </form>
  </UiDialog>
</template>

<style scoped>
.confirm__other {
  align-self: flex-start;
}
</style>
