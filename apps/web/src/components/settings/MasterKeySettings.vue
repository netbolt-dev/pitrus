<script setup lang="ts">
// Whether Pitrus keeps the master key sealed. Either change needs the master key, provided here: to stop keeping it,
// so that someone surely holds it; to keep it, so that it can be sealed for every administrator.
import { parsePublicKey } from "@pitrus/core";
import { computed, ref, useTemplateRef } from "vue";

import type { ErrorCode, KeysOverview } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiBanner, UiButton, UiCopyValue, UiSection, UiStatus } from "../../kit/index.js";
import { keepMasterKey, stopKeepingMasterKey } from "../../keys/flows.js";
import { readMasterKey } from "../../keys/master-key-file.js";
import { errorCode } from "../../passkeys.js";
import { refresh } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import type { MasterKeyInputApi } from "../exposed.js";
import MasterKeyInput from "../MasterKeyInput.vue";

const props = defineProps<{
  masterKey: NonNullable<KeysOverview["masterKey"]>;
  /** The agents whose signing key the rescue file does not give back yet (docs/adr/0057). */
  uncoveredAgents: KeysOverview["agentsWithoutRescueCopy"];
}>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const providing = ref(false);
const uncovered = computed(() => props.uncoveredAgents.map((agent) => agent.serverName || agent.id).join(", "));
const busy = ref(false);
const error = ref<ErrorCode>();
const done = ref<"masterKeyStopped" | "masterKeyKeptDone">();
const input = useTemplateRef<MasterKeyInputApi>("input");

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const publicKey = parsePublicKey(props.masterKey.publicKey);
    const key = await readMasterKey((await input.value?.read()) ?? "", publicKey);
    if (props.masterKey.kept) {
      await stopKeepingMasterKey(key, publicKey);
      done.value = "masterKeyStopped";
    } else {
      await keepMasterKey(key, publicKey);
      done.value = "masterKeyKeptDone";
    }
    // Emptied once done: a refusal leaves the key there, to try again.
    input.value?.clear();
    providing.value = false;
    await refresh();
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSection id="master-key" :title="t('settings.masterKeyTitle')" :description="t('settings.masterKeyIntro')">
    <UiStatus data-testid="master-key-state" :tone="props.masterKey.kept ? 'ok' : 'none'">
      {{ props.masterKey.kept ? t("settings.masterKeyKept") : t("settings.masterKeyNotKept") }}
    </UiStatus>
    <p v-if="!props.masterKey.kept" class="muted">{{ t("settings.masterKeyNotKeptHint") }}</p>
    <UiBanner v-if="props.uncoveredAgents.length > 0" tone="warn" data-testid="agents-without-rescue-copy">
      {{ t("settings.agentsWithoutRescueCopy", { agents: uncovered }) }}
    </UiBanner>
    <UiCopyValue :label="t('settings.masterKeyPublic')" :value="props.masterKey.publicKey" />
    <p v-if="done" role="status">{{ t(`settings.${done}`) }}</p>
    <form v-if="providing" class="form" @submit.prevent="submit">
      <p class="muted">{{ props.masterKey.kept ? t("settings.stopKeepingHint") : t("settings.keepHint") }}</p>
      <MasterKeyInput ref="input" name="master-key-settings" />
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">
          {{ props.masterKey.kept ? t("settings.stopKeeping") : t("settings.keep") }}
        </UiButton>
      </div>
    </form>
    <div v-else class="actions">
      <UiButton
        @click="
          providing = true;
          done = undefined;
        "
      >
        {{ props.masterKey.kept ? t("settings.stopKeeping") : t("settings.keep") }}
      </UiButton>
    </div>
  </UiSection>
</template>
