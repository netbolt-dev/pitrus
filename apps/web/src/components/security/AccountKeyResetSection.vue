<script setup lang="ts">
// The last resort (docs/adr/0011): a new account key, when nothing opens the former one any more. What was sealed to it
// is lost, so a word is typed. A passkey that opens no key, or an account with a password, takes a new password with it.
import { ageStreamEncryption } from "@pitrus/core";
import { ref, useTemplateRef } from "vue";

import { ApiFailure, type ErrorCode } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton, UiConfirmDialog, UiSection } from "../../kit/index.js";
import { resetAccountKey } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { refresh, state } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import type { NewPasswordFieldsApi } from "../exposed.js";
import NewPasswordFields from "../NewPasswordFields.vue";

const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const fields = useTemplateRef<NewPasswordFieldsApi>("fields");
const open = ref(false);
const withPassword = ref(state.installation?.waysIn.password === true);
const busy = ref(false);
const done = ref(false);
const error = ref<ErrorCode>();

async function reset(typed: string): Promise<void> {
  const password = withPassword.value
    ? fields.value?.take({ name: state.session?.account.name ?? "", host: location.hostname })
    : undefined;
  if (withPassword.value && password === undefined) return;
  busy.value = true;
  error.value = undefined;
  done.value = false;
  try {
    if (typed.trim().toLowerCase() !== t("security.resetWord")) {
      throw new ApiFailure("confirmation_mismatch");
    }
    await resetAccountKey(
      () => ageStreamEncryption.generateKeyPair(),
      () => password,
    );
    fields.value?.clear();
    open.value = false;
    done.value = true;
    await refresh();
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
    if (error.value === "prf_unavailable" || error.value === "new_password_needed") withPassword.value = true;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSection :title="t('security.reset')" :description="t('security.resetText')">
    <div class="last-resort">
      <p class="small muted">{{ t("security.resetHint") }}</p>
      <UiButton variant="danger" size="sm" :disabled="busy" @click="open = true">{{
        t("security.resetOpen")
      }}</UiButton>
    </div>
    <p v-if="done" class="small" role="status">{{ t("security.resetDone") }}</p>
  </UiSection>
  <UiConfirmDialog
    v-model:open="open"
    :title="t('security.resetTitle')"
    :description="t('security.resetIntro')"
    :name="t('security.resetWord')"
    :confirm-label="t('security.resetConfirm')"
    :busy="busy"
    @confirm="reset"
  >
    <div v-if="withPassword || error" class="stack-sm extra">
      <ErrorMessage :code="error" />
      <NewPasswordFields
        v-if="withPassword"
        ref="fields"
        :label="state.installation?.waysIn.password ? t('security.newPassword.label') : t('security.backupPassword')"
        :hint="t('recover.way.passwordHint')"
        :again="t('visit.account.again')"
      />
    </div>
  </UiConfirmDialog>
</template>

<style scoped>
.last-resort {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--err) 45%, transparent);
  border-radius: var(--radius-lg);
}

.last-resort p {
  flex: 1 1 280px;
}

.extra {
  margin-bottom: 12px;
}
</style>
