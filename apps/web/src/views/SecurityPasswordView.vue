<script setup lang="ts">
// Another password for the account (docs/adr/0057): typed first, then confirmed with the former one, or with a passkey.
import { computed, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { NewPasswordFieldsApi } from "../components/exposed.js";
import NewPasswordFields from "../components/NewPasswordFields.vue";
import { waysWith } from "../components/security/notice.js";
import SecurityPage from "../components/security/SecurityPage.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton } from "../kit/index.js";
import { startPassword } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const fields = useTemplateRef<NewPasswordFieldsApi>("fields");
const busy = ref(false);
const error = ref<ErrorCode>();
const facts = computed(() => [
  { title: t("security.newPassword.backups"), text: t("security.newPassword.backupsText") },
  { title: t("security.newPassword.devices"), text: t("security.newPassword.devicesText") },
  { title: t("security.newPassword.file"), text: t("security.newPassword.fileText") },
  { title: t("security.newPassword.forgotten"), text: t("security.newPassword.forgottenText") },
]);

async function submit(): Promise<void> {
  const password = fields.value?.take({ name: state.session?.account.name ?? "", host: location.hostname });
  if (password === undefined) return;
  busy.value = true;
  error.value = undefined;
  try {
    await (await startPassword("password")).save(password);
    fields.value?.clear();
    await refresh();
    await router.push(waysWith("passwordChanged"));
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <SecurityPage
    below-ways
    :title="t('security.newPassword.title')"
    :lead="t('security.newPassword.lead')"
    :facts="facts"
  >
    <form class="form" data-testid="new-password" @submit.prevent="submit">
      <NewPasswordFields
        ref="fields"
        :label="t('security.newPassword.label')"
        :hint="t('visit.account.passwordHint')"
        :again="t('visit.account.again')"
      />
      <p class="small muted">{{ t("security.newPassword.after") }}</p>
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("security.newPassword.submit") }}</UiButton>
        <UiButton variant="ghost" :disabled="busy" :to="{ name: 'security-ways' }">{{ t("kit.cancel") }}</UiButton>
      </div>
    </form>
    <template #aside>
      <RouterLink :to="{ name: 'recover' }" class="small">{{ t("security.newPassword.useFile") }}</RouterLink>
    </template>
  </SecurityPage>
</template>
