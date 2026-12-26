<script setup lang="ts">
// The rescue file, fourth step of the first visit (docs/adr/0057): one file to keep away from the server, with the
// recovery codes of the account and the master key (docs/architecture.md, section 3.1; docs/adr/0007), created in
// this browser when it is downloaded. The master key is then sealed for the administrators, and certifies this
// installation for its own backups. The file stays in memory until the step ends (first-visit.ts): a second download
// gives the same one. A page closed before the end lost it: the next file replaces its codes, and the page says so.
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

import { ageStreamEncryption } from "@pitrus/core";

import { api, type ErrorCode } from "../api.js";
import { downloadText } from "../components/download.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import PairsDiagram from "../components/visit/PairsDiagram.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { endVisit, keepPendingFile, pendingFile } from "../first-visit.js";
import { useTexts } from "../i18n/index.js";
import { UiBanner, UiBulletList, UiButton, UiCheckbox, UiIcon } from "../kit/index.js";
import { shortFingerprint } from "../keys/fingerprint.js";
import { recordMasterKey } from "../keys/flows.js";
import { rescueFile, rescueFileName } from "../keys/master-key-file.js";
import { confirmation, lightConfirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";
import { certifyThisInterface } from "../tool-backup.js";

const { t } = useTexts();
const router = useRouter();
/** The name of the file, once downloaded. */
const fileName = ref<string>();
const kept = ref(false);
const busy = ref<"download" | "finish">();
const error = ref<ErrorCode>();
/** The account has codes already, from a file downloaded before this page was closed. */
const replaces = computed(() => state.installation?.inPlace.recoveryCodes === true && pendingFile() === undefined);

const pairs = computed(() => [
  {
    from: { title: t("visit.rescueFile.codes"), text: t("visit.rescueFile.codesFor"), icon: "list" as const },
    to: { title: t("visit.rescueFile.signInLost"), text: t("visit.rescueFile.signInLostText") },
  },
  {
    from: { title: t("visit.rescueFile.key"), text: t("visit.rescueFile.keyFor"), icon: "key" as const },
    to: { title: t("visit.rescueFile.serverLost"), text: t("visit.rescueFile.serverLostText") },
  },
]);
const places = computed(() => [
  {
    title: t("visit.rescueFile.good"),
    tone: "ok" as const,
    items: [
      { text: t("visit.rescueFile.goodManager") },
      { text: t("visit.rescueFile.goodStick") },
      { text: t("visit.rescueFile.goodPrinted") },
    ],
  },
  {
    title: t("visit.rescueFile.bad"),
    tone: "err" as const,
    items: [
      { text: t("visit.rescueFile.badServer") },
      { text: t("visit.rescueFile.badStorage") },
      { text: t("visit.rescueFile.badShared") },
    ],
  },
]);
const facts = computed(() => [
  { title: t("visit.purpose"), text: t("visit.rescueFile.purposeText") },
  { title: t("visit.when"), text: t("visit.rescueFile.whenText") },
  { title: t("visit.whyMandatory"), text: t("visit.rescueFile.mandatoryText") },
  { title: t("visit.rescueFile.yours"), text: t("visit.rescueFile.yoursText") },
]);

async function run(what: "download" | "finish", action: () => Promise<void>): Promise<void> {
  busy.value = what;
  error.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = undefined;
  }
}

/** The file of this step, made at its first download. */
async function file() {
  const made = pendingFile();
  if (made !== undefined) return made;
  const pair = await ageStreamEncryption.generateKeyPair();
  const token = await (replaces.value ? confirmation : lightConfirmation)("recoveryCodes");
  const { recoveryCodes } = await api.makeRecoveryCodes(token);
  const text = rescueFile(pair, recoveryCodes, new Date(), {
    intro: t("rescueFile.fileIntro", { address: location.origin }),
    codes: t("rescueFile.fileCodes"),
    masterKey: t("rescueFile.fileMasterKey"),
  });
  const next = { pair, text };
  keepPendingFile(next);
  return next;
}

function download(): Promise<void> {
  return run("download", async () => {
    const { pair, text } = await file();
    const name = rescueFileName(location.hostname, await shortFingerprint(pair.publicKey));
    downloadText(name, text);
    fileName.value = name;
  });
}

function finish(): Promise<void> {
  return run("finish", async () => {
    const made = pendingFile();
    if (made === undefined) return;
    await recordMasterKey(made.pair);
    // The backups of Pitrus itself begin once the master key certified this installation: if it fails here, the
    // overview says so and offers it again.
    await certifyThisInterface(made.pair.privateKey).catch(() => undefined);
    endVisit();
    await refresh();
    await router.push({ name: "visit-alerts" });
  });
}
</script>

<template>
  <VisitPage
    :current="4"
    kind="mandatory"
    :title="t('visit.rescueFile.title')"
    :lead="t('visit.rescueFile.lead')"
    :facts="facts"
  >
    <PairsDiagram :pairs="pairs" :frame="t('visit.rescueFile.name')" />
    <UiBanner v-if="replaces && !fileName" tone="info" data-testid="new-codes">
      {{ t("visit.rescueFile.replaces") }}
    </UiBanner>
    <div class="stack-sm">
      <p v-if="fileName" class="file" role="status">
        <UiIcon name="check" :size="16" class="file__tick" />
        <span class="mono file__name">{{ fileName }}</span>
        <UiButton variant="ghost" size="sm" @click="download">{{ t("rescueFile.downloadAgain") }}</UiButton>
      </p>
      <div v-else class="actions">
        <UiButton variant="primary" icon="download" :loading="busy === 'download'" @click="download">
          {{ t("visit.rescueFile.download") }}
        </UiButton>
      </div>
      <p class="muted">{{ fileName ? t("rescueFile.stay") : t("visit.rescueFile.downloadHint") }}</p>
    </div>
    <div class="places">
      <UiBulletList v-for="place in places" :key="place.title" :groups="[place]" />
    </div>
    <UiCheckbox
      v-model="kept"
      :label="t('rescueFile.confirm')"
      :hint="t('visit.rescueFile.confirmHint')"
      :disabled="!fileName"
    />
    <ErrorMessage :code="error" />
    <div class="actions">
      <UiButton
        :variant="fileName ? 'primary' : 'secondary'"
        :disabled="!fileName || !kept"
        :loading="busy === 'finish'"
        @click="finish"
      >
        {{ t("visit.continue") }}
      </UiButton>
      <UiButton variant="ghost" :to="{ name: 'visit-platform' }">{{ t("visit.back") }}</UiButton>
    </div>
  </VisitPage>
</template>

<style scoped>
.places {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
  gap: 24px;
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
