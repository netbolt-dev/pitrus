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
// The rescue file (docs/adr/0054), second step of the first visit: one file, to keep away from the server, with the
// recovery codes of the account and the master key (architecture, section 3.1; docs/adr/0007), created in this browser.
// The master key is then sealed for the administrators, or not kept, under the options: its file is then provided once
// more before the visit goes on, the proof it was kept. A visit cut short lost the codes the account was given: the
// file then takes new ones, and the page says so first.
import { computed, onMounted, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { MasterKeyInputApi } from "../components/exposed.js";
import FirstVisitJourney from "../components/FirstVisitJourney.vue";
import MasterKeyInput from "../components/MasterKeyInput.vue";
import { forgetVisitCodes, visitCodes } from "../first-visit.js";
import { useTexts } from "../i18n/index.js";
import {
  type RadioOption,
  UiBanner,
  UiBulletList,
  UiButton,
  UiCheckbox,
  UiCopyValue,
  UiDisclosure,
  UiIcon,
  UiRadioGroup,
  UiSpinner,
} from "../kit/index.js";
import { shortFingerprint } from "../keys/fingerprint.js";
import { recordMasterKey } from "../keys/flows.js";
import { readMasterKey, rescueFile, rescueFileName } from "../keys/master-key-file.js";
import { confirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh } from "../session.js";
import { certifyThisInterface } from "../tool-backup.js";

const { t } = useTexts();
const router = useRouter();
const publicKey = ref<string>();
const fileName = ref("");
/** The codes the account was given are lost: the file takes new ones, which replace them. */
const newCodes = visitCodes() === undefined;
/** The text of the file once made: a second download gives the same one. Never in the state of Vue. */
let text: string | undefined;
const downloaded = ref(false);
const saved = ref(false);
const kept = ref(true);
const busy = ref(false);
const downloading = ref(false);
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
const uses = computed(() => [{ text: t("rescueFile.useCodes") }, { text: t("rescueFile.useMasterKey") }]);

onMounted(async () => {
  const { pair } = await keyPair();
  fileName.value = rescueFileName(location.hostname, await shortFingerprint(pair.publicKey));
  publicKey.value = pair.publicKey;
});

/** The text of the file, with the codes of the account, or new ones when a reload lost them. */
async function fileText(): Promise<string> {
  if (text !== undefined) return text;
  const { pair, created } = await keyPair();
  const codes = visitCodes() ?? (await api.replaceRecoveryCodes(await confirmation("recoveryCodes"))).recoveryCodes;
  text = rescueFile(pair, codes, created, {
    intro: t("rescueFile.fileIntro", { address: location.origin }),
    codes: t("rescueFile.fileCodes"),
    masterKey: t("rescueFile.fileMasterKey"),
  });
  return text;
}

async function download(): Promise<void> {
  downloading.value = true;
  error.value = undefined;
  try {
    const url = URL.createObjectURL(new Blob([await fileText()], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName.value;
    link.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
    downloaded.value = true;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    downloading.value = false;
  }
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
    text = undefined;
    forgetVisitCodes();
    await refresh();
    if (certified === undefined) {
      await router.push({ name: "first-settings" });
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
  <section v-if="uncertified" class="stack" aria-labelledby="rescue-file-title">
    <FirstVisitJourney :current="1" />
    <div class="stack-sm">
      <h1 id="rescue-file-title">{{ t("masterKey.keptTitle") }}</h1>
      <p class="lead">{{ t("masterKey.uncertifiedIntro") }}</p>
    </div>
    <UiBanner tone="err" announce data-testid="master-key-uncertified">{{ t("masterKey.uncertified") }}</UiBanner>
    <ErrorMessage :code="uncertified" />
    <UiButton variant="primary" class="wide" @click="router.push({ name: 'first-settings' })">
      {{ t("rescueFile.continue") }}
    </UiButton>
  </section>
  <section v-else class="stack" aria-labelledby="rescue-file-title">
    <FirstVisitJourney :current="1" />
    <div class="stack-sm">
      <h1 id="rescue-file-title">{{ t("rescueFile.title") }}</h1>
      <p class="lead">{{ t("rescueFile.intro") }}</p>
    </div>
    <UiSpinner v-if="!publicKey" :label="t('app.loading')" />
    <template v-else>
      <UiBulletList :groups="[{ items: uses }]" />
      <UiBanner>{{ t("rescueFile.warning") }}</UiBanner>
      <UiBanner v-if="newCodes && !downloaded" tone="info" data-testid="new-codes">{{
        t("rescueFile.newCodes")
      }}</UiBanner>
      <p v-if="downloaded" class="file-done" role="status">
        <UiIcon name="check" :size="14" class="file-done__tick" />
        <span class="mono file-done__name">{{ fileName }}</span>
        <UiButton variant="ghost" size="sm" @click="download">{{ t("rescueFile.downloadAgain") }}</UiButton>
      </p>
      <p v-if="downloaded" class="small muted">{{ t("rescueFile.stay") }}</p>
      <UiButton
        v-if="!downloaded"
        variant="primary"
        icon="download"
        class="wide"
        :loading="downloading"
        @click="download"
      >
        {{ t("rescueFile.download") }}
      </UiButton>
      <UiCheckbox
        v-model="saved"
        :label="t('rescueFile.confirm')"
        :hint="t('masterKey.storeHint')"
        :disabled="!downloaded"
      />
      <UiDisclosure :label="t('rescueFile.options')">
        <div class="stack">
          <UiRadioGroup v-model="kept" :label="t('masterKey.keepTitle')" :options="keepOptions" variant="cards" />
          <div class="stack-sm">
            <span class="ui-field__label" aria-hidden="true">{{ t("masterKey.publicKey") }}</span>
            <UiCopyValue :label="t('masterKey.publicKey')" :value="publicKey" data-testid="master-public-key" />
          </div>
        </div>
      </UiDisclosure>
      <div v-if="!kept" class="stack-sm">
        <p class="muted small">{{ t("masterKey.provideAgain") }}</p>
        <MasterKeyInput ref="provided" name="first-visit-master-key" file-only />
      </div>
      <ErrorMessage :code="error" />
      <div class="stack-sm">
        <UiButton variant="primary" :disabled="!downloaded || !saved" :loading="busy" class="wide" @click="finish">
          {{ t("rescueFile.continue") }}
        </UiButton>
        <p class="subtle small centered">{{ t("rescueFile.passkeyHint") }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
/* The title takes two lines in the narrow column of the first visit. */
h1 {
  line-height: 1.2;
  text-wrap: balance;
}

.wide {
  width: 100%;
  justify-content: center;
}

.centered {
  text-align: center;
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
