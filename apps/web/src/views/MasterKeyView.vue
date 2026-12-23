<script lang="ts">
import { ageStreamEncryption, type KeyPair } from "@pitrus/core";

// The key pair of this page's visit, made once: leaving the page and coming back shows the same key, whose file may
// already be downloaded. A module variable, outside Vue's state, dropped once the key is recorded. A reload of the
// page makes another, never recorded.
let pending: Promise<{ pair: KeyPair; created: Date }> | undefined;

function keyPair(): Promise<{ pair: KeyPair; created: Date }> {
  pending ??= ageStreamEncryption.generateKeyPair().then((pair) => ({ pair, created: new Date() }));
  return pending;
}
</script>

<script setup lang="ts">
// The first visit's master key (architecture, section 3.1; docs/adr/0007), its last step: created in this browser,
// downloaded to be kept away from the server, then sealed for the administrators or not kept. Not kept, its file is
// provided once more before the visit finishes: the proof it was kept.
import { computed, onMounted, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { MasterKeyInputApi } from "../components/exposed.js";
import FirstVisitJourney from "../components/FirstVisitJourney.vue";
import MasterKeyInput from "../components/MasterKeyInput.vue";
import { useTexts } from "../i18n/index.js";
import {
  type RadioOption,
  UiBanner,
  UiButton,
  UiCheckbox,
  UiCopyValue,
  UiIcon,
  UiRadioGroup,
  UiSection,
  UiSpinner,
} from "../kit/index.js";
import { shortFingerprint } from "../keys/fingerprint.js";
import { recordMasterKey } from "../keys/flows.js";
import { masterKeyFile, masterKeyFileName, readMasterKey } from "../keys/master-key-file.js";
import { errorCode } from "../passkeys.js";
import { refresh } from "../session.js";
import { certifyThisInterface } from "../tool-backup.js";

const { t } = useTexts();
const router = useRouter();
const publicKey = ref<string>();
const fileName = ref("");
const downloaded = ref(false);
const saved = ref(false);
const kept = ref(true);
const busy = ref(false);
const error = ref<ErrorCode>();
/** Why the certification of this installation failed once the master key was recorded, if it did. */
const uncertified = ref<ErrorCode>();
const provided = useTemplateRef<MasterKeyInputApi>("provided");
const keepOptions = computed<RadioOption<boolean>[]>(() => [
  {
    value: true,
    label: t("masterKey.keepSealed"),
    note: t("masterKey.recommended"),
    hint: t("masterKey.keepSealedHint"),
  },
  { value: false, label: t("masterKey.provide"), hint: t("masterKey.provideHint") },
]);

onMounted(async () => {
  const { pair } = await keyPair();
  fileName.value = masterKeyFileName(location.hostname, await shortFingerprint(pair.publicKey));
  publicKey.value = pair.publicKey;
});

async function download(): Promise<void> {
  const { pair, created } = await keyPair();
  const url = URL.createObjectURL(new Blob([masterKeyFile(pair, created)], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName.value;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
  downloaded.value = true;
}

async function finish(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const { pair } = await keyPair();
    if (!kept.value) {
      // Nobody else will ever have this key: the file downloaded must be at hand, and the right one.
      await readMasterKey((await provided.value?.read()) ?? "", pair.publicKey);
    }
    await recordMasterKey(pair, kept.value);
    // The tool backups begin once the master key certified this installation; if it fails here, the screen says so,
    // and the overview offers it again.
    const certified = await certifyThisInterface(pair.privateKey).then(
      () => undefined,
      (failure: unknown) => errorCode(failure),
    );
    provided.value?.clear();
    pending = undefined;
    await refresh();
    if (certified === undefined) {
      await router.push({ name: "overview" });
    } else {
      uncertified.value = certified;
    }
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section v-if="uncertified" class="stack" aria-labelledby="master-key-title">
    <FirstVisitJourney :current="3" />
    <div class="stack-sm">
      <h1 id="master-key-title">{{ t("masterKey.keptTitle") }}</h1>
      <p class="lead">{{ t("masterKey.uncertifiedIntro") }}</p>
    </div>
    <UiBanner tone="err" announce data-testid="master-key-uncertified">{{ t("masterKey.uncertified") }}</UiBanner>
    <ErrorMessage :code="uncertified" />
    <UiButton variant="primary" class="wide" @click="router.push({ name: 'overview' })">
      {{ t("masterKey.toOverview") }}
    </UiButton>
  </section>
  <section v-else class="stack" aria-labelledby="master-key-title">
    <FirstVisitJourney :current="3" />
    <div class="stack-sm">
      <h1 id="master-key-title">{{ t("masterKey.title") }}</h1>
      <p class="lead">{{ t("masterKey.intro") }}</p>
    </div>
    <UiSpinner v-if="!publicKey" :label="t('app.loading')" />
    <template v-else>
      <div class="stack-sm">
        <span class="ui-field__label" aria-hidden="true">{{ t("masterKey.publicKey") }}</span>
        <UiCopyValue :label="t('masterKey.publicKey')" :value="publicKey" data-testid="master-public-key" />
      </div>
      <UiBanner>{{ t("masterKey.leaveWarning") }}</UiBanner>
      <UiSection
        :title="t('masterKey.storeTitle')"
        :description="t('masterKey.storeHint')"
        :aside="false"
        :step="{ number: 1, state: downloaded && saved ? 'done' : 'current' }"
        class="numbered"
      >
        <div class="stack">
          <p v-if="downloaded" class="file-done" role="status">
            <UiIcon name="check" :size="14" class="file-done__tick" />
            <span class="mono file-done__name">{{ fileName }}</span>
            <span class="subtle">{{ t("masterKey.downloaded") }}</span>
          </p>
          <UiButton v-else variant="primary" icon="download" class="wide" @click="download">
            {{ t("masterKey.download") }}
          </UiButton>
          <UiCheckbox v-model="saved" :label="t('masterKey.confirm')" :disabled="!downloaded" />
        </div>
      </UiSection>
      <UiSection :title="t('masterKey.keepTitle')" :aside="false" :step="{ number: 2, state: 'todo' }" class="numbered">
        <div class="stack">
          <UiRadioGroup
            v-model="kept"
            :label="t('masterKey.keepTitle')"
            :options="keepOptions"
            variant="cards"
            hide-label
          />
          <template v-if="!kept">
            <p class="muted small">{{ t("masterKey.provideAgain") }}</p>
            <MasterKeyInput ref="provided" name="first-visit-master-key" file-only />
          </template>
        </div>
      </UiSection>
      <ErrorMessage :code="error" />
      <UiButton variant="primary" :disabled="!downloaded || !saved" :loading="busy" class="wide" @click="finish">
        {{ t("masterKey.finish") }}
      </UiButton>
    </template>
  </section>
</template>

<style scoped>
.wide {
  width: 100%;
  justify-content: center;
}

.numbered {
  padding: 8px 0;
  border-top: 0;
}

.numbered :deep(.ui-section__body),
.numbered :deep(.ui-section__description) {
  padding-left: 32px;
}

.file-done {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
  font-size: 13px;
}

.file-done__tick {
  color: var(--ok);
}

.file-done__name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
