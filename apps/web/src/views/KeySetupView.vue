<script setup lang="ts">
// The administrator's account key, when their visit was cut short before it was made (docs/adr/0054): sealed with the
// PRF output of their passkey, or with a passphrase where the passkey has none. The rest of the account's step.
import { ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { PassphraseFieldsApi } from "../components/exposed.js";
import FirstVisitJourney from "../components/FirstVisitJourney.vue";
import PassphraseFields from "../components/PassphraseFields.vue";
import { useTexts } from "../i18n/index.js";
import { UiBanner, UiButton, UiDisclosure } from "../kit/index.js";
import { protectWithPassphrase, protectWithPasskey } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const busy = ref(false);
const error = ref<ErrorCode>();
const withPassphrase = ref(false);
const noPrf = ref(false);
const ready = ref(false);
const fields = useTemplateRef<PassphraseFieldsApi>("fields");
/** An invited administrator joins an installation whose master key exists already. */
const guest = state.installation?.masterKey !== "missing";

async function finish(): Promise<void> {
  await refresh();
  await router.push({ name: "overview" });
}

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

function usePasskey(): Promise<void> {
  return run(async () => {
    if (await protectWithPasskey()) {
      await finish();
    } else {
      noPrf.value = true;
      withPassphrase.value = true;
    }
  });
}

function usePassphrase(): Promise<void> {
  return run(async () => {
    await protectWithPassphrase(fields.value?.read() ?? "");
    fields.value?.clear();
    await finish();
  });
}

function back(): void {
  withPassphrase.value = false;
  error.value = undefined;
}
</script>

<template>
  <section class="stack" aria-labelledby="key-setup-title">
    <FirstVisitJourney :current="0" :guest="guest" />
    <div class="stack-sm">
      <h1 id="key-setup-title">{{ t("keySetup.title") }}</h1>
      <p class="lead">{{ t("keySetup.intro") }}</p>
    </div>
    <div v-if="!withPassphrase" class="stack key-choice">
      <div class="stack-sm">
        <UiButton variant="primary" icon="key" :loading="busy" class="wide" @click="usePasskey">
          {{ t("keySetup.passkey") }}
        </UiButton>
        <p class="subtle small centered">{{ t("keySetup.passkeyHint") }}</p>
      </div>
      <ErrorMessage :code="error" />
      <p class="or" aria-hidden="true">
        <span>{{ t("keySetup.or") }}</span>
      </p>
      <UiButton :disabled="busy" class="wide" @click="withPassphrase = true">{{
        t("keySetup.usePassphrase")
      }}</UiButton>
    </div>
    <form v-else class="form key-choice" @submit.prevent="usePassphrase">
      <UiBanner v-if="noPrf" tone="info" announce>{{ t("keySetup.noPrf") }}</UiBanner>
      <h2 class="key-choice__title">{{ t("keySetup.passphraseTitle") }}</h2>
      <PassphraseFields ref="fields" name="key-setup" @ready="ready = $event" />
      <p class="muted small">{{ t("keySetup.passphraseWarning") }}</p>
      <UiDisclosure :label="t('keySetup.chooseWell')">
        <p class="muted small">{{ t("keySetup.passphraseHint") }}</p>
      </UiDisclosure>
      <ErrorMessage :code="error" />
      <UiButton type="submit" variant="primary" :loading="busy" :disabled="!ready" class="wide">
        {{ t("keySetup.passphraseSubmit") }}
      </UiButton>
      <UiButton v-if="!noPrf" variant="ghost" class="wide" @click="back">{{ t("keySetup.usePasskey") }}</UiButton>
    </form>
  </section>
</template>

<style scoped>
.key-choice {
  margin-top: 16px;
}

.key-choice__title {
  font-size: 15px;
}

.wide {
  width: 100%;
  justify-content: center;
}

.centered {
  text-align: center;
}

.or {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--subtle);
  font-size: 12px;
}

.or::before,
.or::after {
  flex: 1;
  height: 1px;
  background: var(--line);
  content: "";
}
</style>
