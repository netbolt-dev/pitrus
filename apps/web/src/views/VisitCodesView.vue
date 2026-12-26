<script setup lang="ts">
// The recovery codes of an invited administrator, second and last step of their visit (docs/adr/0057): a text file
// made here, to keep. The key of the backups is not theirs to download: another administrator opens the backups for
// them, once they have compared the fingerprint of the account by voice (docs/adr/0011).
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode } from "../api.js";
import { downloadText } from "../components/download.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiCheckbox, UiCopyValue, UiIcon } from "../kit/index.js";
import { fingerprint } from "../keys/fingerprint.js";
import { lightConfirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
/** The text of the file once made: a second download gives the same one. Never in the state of Vue. */
let text: string | undefined;
const downloaded = ref(false);
const kept = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();
/** The fingerprint of the account's public key, no secret, while the backups are not open to this account. */
const toRead = ref<string>();
const FILE_NAME = "pitrus-recovery-codes.txt";

const facts = computed(() => [
  { title: t("visit.codes.opens"), text: t("visit.codes.opensText") },
  ...(toRead.value === undefined
    ? []
    : [
        { title: t("visit.codes.waiting"), text: t("visit.codes.waitingText") },
        { title: t("visit.codes.once"), text: t("visit.codes.onceText") },
        { title: t("visit.codes.voice"), text: t("visit.codes.voiceText") },
      ]),
]);

onMounted(async () => {
  try {
    const { masterKey, accountKey, administrators } = await api.keys();
    const own = administrators.find(({ id }) => id === state.session?.account.id);
    if (masterKey?.kept === true && accountKey !== null && own?.masterKey !== true) {
      toRead.value = await fingerprint(accountKey.publicKey);
    }
  } catch (failure) {
    error.value = errorCode(failure);
  }
});

async function fileText(): Promise<string> {
  if (text !== undefined) return text;
  const { recoveryCodes } = await api.makeRecoveryCodes(await lightConfirmation("recoveryCodes"));
  const intro = t("visit.codes.fileIntro", { name: state.session?.account.name ?? "", address: location.origin });
  text = `${[intro, t("visit.codes.fileUse"), "", ...recoveryCodes].join("\n")}\n`;
  return text;
}

async function download(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    downloadText(FILE_NAME, await fileText());
    downloaded.value = true;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function enter(): Promise<void> {
  await refresh();
  await router.push({ name: "overview" });
}
</script>

<template>
  <VisitPage
    :current="2"
    guest
    kind="mandatory"
    :title="t('visit.codes.title')"
    :lead="t('visit.codes.lead')"
    :facts="facts"
  >
    <div class="stack">
      <div class="stack-sm">
        <h2 class="part">{{ t("visit.codes.downloadTitle") }}</h2>
        <p class="muted">{{ t("visit.codes.downloadText") }}</p>
      </div>
      <p v-if="downloaded" class="file" role="status">
        <UiIcon name="check" :size="16" class="file__tick" />
        <span class="mono file__name">{{ FILE_NAME }}</span>
        <UiButton variant="ghost" size="sm" @click="download">{{ t("rescueFile.downloadAgain") }}</UiButton>
      </p>
      <div v-else class="actions">
        <UiButton variant="primary" icon="download" :loading="busy" @click="download">
          {{ t("visit.codes.download") }}
        </UiButton>
      </div>
      <UiCheckbox
        v-model="kept"
        :label="t('visit.codes.confirm')"
        :hint="t('visit.rescueFile.confirmHint')"
        :disabled="!downloaded"
      />
    </div>
    <div v-if="toRead" class="stack">
      <div class="stack-sm">
        <h2 class="part">{{ t("visit.codes.shareTitle") }}</h2>
        <p class="muted">{{ t("visit.codes.shareText") }}</p>
      </div>
      <div class="stack-sm">
        <span class="ui-field__label" aria-hidden="true">{{ t("visit.codes.fingerprint") }}</span>
        <UiCopyValue :value="toRead" :label="t('visit.codes.fingerprint')" data-testid="own-fingerprint" />
      </div>
    </div>
    <ErrorMessage :code="error" />
    <div class="actions">
      <UiButton :variant="downloaded ? 'primary' : 'secondary'" :disabled="!downloaded || !kept" @click="enter">
        {{ t("visit.codes.enter") }}
      </UiButton>
    </div>
  </VisitPage>
</template>

<style scoped>
.part {
  font-size: 17px;
  line-height: 25px;
}

.file {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
}

.file__tick {
  flex: none;
  color: var(--ok);
}

.file__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
}
</style>
