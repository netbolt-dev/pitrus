<script setup lang="ts">
// The password of the backups (docs/adr/0057), for an account whose passkeys may not all open them: it opens the
// account key, and never signs in. An account that signs in with a password has none: its password opens the backups.
import { ref, useTemplateRef } from "vue";

import { api, type ErrorCode, type KeysOverview } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton, UiDialog, UiSection, UiStatus } from "../../kit/index.js";
import { setPassphrase } from "../../keys/flows.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { state } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import type { NewPasswordFieldsApi } from "../exposed.js";
import NewPasswordFields from "../NewPasswordFields.vue";

const props = defineProps<{ accountKey: NonNullable<KeysOverview["accountKey"]> }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const fields = useTemplateRef<NewPasswordFieldsApi>("fields");
const editing = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();
const DONE = { saved: "security.backupPasswordSaved", removed: "security.backupPasswordRemoved" } as const;
const done = ref<keyof typeof DONE>();

async function run(action: () => Promise<keyof typeof DONE>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  done.value = undefined;
  try {
    done.value = await action();
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<void> {
  const password = fields.value?.take({ name: state.session?.account.name ?? "", host: location.hostname });
  if (password === undefined) return;
  await run(async () => {
    await setPassphrase(password, props.accountKey.passphrase);
    fields.value?.clear();
    editing.value = false;
    return "saved";
  });
}

function remove(): Promise<void> {
  return run(async () => {
    await api.removeUnlockMethod("passphrase", await confirmation("passphrase"));
    return "removed";
  });
}

function edit(): void {
  error.value = undefined;
  editing.value = true;
}
</script>

<template>
  <UiSection :title="t('security.backupPassword')" :description="t('security.backupPasswordText')">
    <div class="line">
      <UiStatus :tone="accountKey.passphrase ? 'ok' : 'none'" data-testid="passphrase-state">
        {{ accountKey.passphrase ? t("security.backupPasswordSet") : t("security.backupPasswordNone") }}
      </UiStatus>
      <span class="actions">
        <UiButton size="sm" :disabled="busy" @click="edit">
          {{ accountKey.passphrase ? t("security.backupPasswordChange") : t("security.backupPasswordChoose") }}
        </UiButton>
        <UiButton v-if="accountKey.passphrase" variant="ghost" size="sm" :disabled="busy" @click="remove">
          {{ t("security.backupPasswordRemove") }}
        </UiButton>
      </span>
    </div>
    <p v-if="done" class="small" role="status">
      {{ t(DONE[done]) }}
    </p>
    <ErrorMessage v-if="!editing" :code="error" />
  </UiSection>
  <UiDialog
    v-model:open="editing"
    :title="t('security.backupPasswordTitle')"
    :description="t('security.backupPasswordText')"
  >
    <form id="backup-password-form" class="form" @submit.prevent="save">
      <NewPasswordFields
        ref="fields"
        :label="t('security.backupPassword')"
        :hint="t('recover.way.passwordHint')"
        :again="t('visit.account.again')"
      />
      <ErrorMessage :code="error" />
    </form>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="editing = false">{{ t("kit.cancel") }}</UiButton>
      <UiButton type="submit" form="backup-password-form" variant="primary" :loading="busy">
        {{ t("security.backupPasswordSave") }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
