<script setup lang="ts">
// The rest of the account's step, when it was cut short before the account had its key (docs/adr/0057): the passkey
// that signs in makes it in one gesture, or a password of the backups does when that passkey cannot decrypt.
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import BackupPassword from "../components/visit/BackupPassword.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton } from "../kit/index.js";
import { protectWithPassphrase, protectWithPasskey } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const busy = ref(false);
const error = ref<ErrorCode>();
const cannotDecrypt = ref(false);
/** An invited administrator joins an installation whose rescue file exists already. */
const guest = state.installation?.masterKey !== "missing";
const facts = computed(() => [
  { title: t("visit.whyScreen"), text: t("visit.unfinished.whyText") },
  { title: t("visit.purpose"), text: t("visit.account.purposeText") },
]);

async function finish(): Promise<void> {
  await refresh();
  await router.push({ name: "visit-storage" });
}

async function usePasskey(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    if (await protectWithPasskey()) await finish();
    else cannotDecrypt.value = true;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BackupPassword v-if="cannotDecrypt" :guest="guest" :protect="protectWithPassphrase" @done="finish" />
  <VisitPage
    v-else
    :current="1"
    kind="mandatory"
    :guest="guest"
    :title="t('visit.unfinished.title')"
    :lead="t('visit.unfinished.lead')"
    :facts="facts"
  >
    <div class="stack">
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton variant="primary" icon="key" :loading="busy" @click="usePasskey">
          {{ t("visit.unfinished.usePasskey") }}
        </UiButton>
      </div>
    </div>
  </VisitPage>
</template>
