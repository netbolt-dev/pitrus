<script setup lang="ts">
// The error of a procedure's page (docs/adr/0027), and the form that answers it when it asks for a key. The secrets a
// procedure needs (the platform key, the agent's key) are held by the server for a while only: when one is missing,
// the page says how to hand it over again. A restore needs the keys of its backups until its data is read: the page
// opens them in this browser with the master key, or with the passkey when Pitrus keeps it, and hands them over
// (docs/adr/0033). Each form is a card beside the steps.
import { useTemplateRef } from "vue";

import { api, type ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, UiButton, UiCard, UiSecretField } from "../../kit/index.js";
import { handOverChainKeys, handOverSealedPlatformKey } from "../../keys/flows.js";
import { handOverSigningKeyOf } from "../../keys/handover.js";
import { errorCode } from "../../passkeys.js";
import ErrorMessage from "../ErrorMessage.vue";
import type { MasterKeyInputApi } from "../exposed.js";
import MasterKeyInput from "../MasterKeyInput.vue";
import { useProcedurePage } from "./context.js";

const props = defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();
const { id, error, busy, masterKept, keySealed, chainKeysAsked, cleanable, cleaning, run } = useProcedurePage();
const mainPassword = useTemplateRef<FieldApi>("mainPassword");
const masterKey = useTemplateRef<MasterKeyInputApi>("masterKey");

/** Hands over the key the run lacks, opened with the passkey, then runs on. */
async function handOver(give: () => Promise<unknown>): Promise<void> {
  busy.value = true;
  try {
    await give();
  } catch (failure) {
    error.value = errorCode(failure);
    busy.value = false;
    return;
  }
  busy.value = false;
  await run(false);
}

async function handOverMainPassword(): Promise<void> {
  const databaseId = props.procedure.databaseId;
  const password = mainPassword.value?.read() ?? "";
  if (databaseId == null || password === "") {
    return;
  }
  busy.value = true;
  try {
    await api.handOverMainPassword(databaseId, password);
    mainPassword.value?.clear();
  } catch (failure) {
    error.value = errorCode(failure);
    busy.value = false;
    return;
  }
  busy.value = false;
  await run(false);
}

/** Opens the keys of the restore's backups here, with the master key, and hands them over; then runs on. */
async function openChainKeys(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const text = masterKept.value ? undefined : await masterKey.value?.read();
    await handOverChainKeys(id.value, text);
    masterKey.value?.clear();
  } catch (failure) {
    error.value = errorCode(failure);
    busy.value = false;
    return;
  }
  busy.value = false;
  await run(false);
}
</script>

<template>
  <ErrorMessage :code="error" />
  <UiCard
    v-if="error === 'signing_key_needed'"
    :title="t('procedure.signingKey')"
    :description="t('procedure.signingKeyHint')"
  >
    <template #actions>
      <UiButton variant="primary" :loading="busy" @click="handOver(() => handOverSigningKeyOf(procedure))">{{
        t("procedure.signingKey")
      }}</UiButton>
    </template>
  </UiCard>
  <form v-else-if="error === 'main_password_needed'" @submit.prevent="handOverMainPassword">
    <UiCard :title="t('instruction.mainPassword')">
      <UiSecretField
        ref="mainPassword"
        :label="t('instruction.mainPassword')"
        :hint="t('instruction.mainPasswordHint')"
        mono
      />
      <template #actions>
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("instruction.handOver") }}</UiButton>
      </template>
    </UiCard>
  </form>
  <form v-else-if="chainKeysAsked" data-testid="chain-keys" @submit.prevent="openChainKeys">
    <UiCard :title="t('procedure.chainKeys')" :description="t('procedure.chainKeysHint')">
      <template v-if="!masterKept">
        <MasterKeyInput ref="masterKey" name="procedure-master-key" />
        <p class="subtle small">{{ t("procedure.masterKeyHint") }}</p>
      </template>
      <template #actions>
        <UiButton type="submit" variant="primary" :icon="masterKept ? 'key' : undefined" :loading="busy">{{
          masterKept ? t("procedure.chainKeysPasskey") : t("procedure.chainKeys")
        }}</UiButton>
        <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="cleaning = true">{{
          t("procedure.cleanUp")
        }}</UiButton>
      </template>
    </UiCard>
  </form>
  <div v-else-if="error === 'platform_key_needed'" class="actions">
    <UiButton
      v-if="keySealed"
      variant="primary"
      icon="key"
      :loading="busy"
      @click="handOver(() => handOverSealedPlatformKey())"
    >
      {{ t("settings.unlockAndHandOver") }}
    </UiButton>
    <UiButton v-else :to="{ name: 'settings' }">{{ t("databases.toSettings") }}</UiButton>
  </div>
</template>
