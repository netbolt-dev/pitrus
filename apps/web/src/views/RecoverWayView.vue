<script setup lang="ts">
// Getting back in, second page (docs/adr/0057): the new way in, chosen among the same three as at the first visit. For
// a quarter of an hour, the recovery code stands for a confirmation. The account takes a new key, and the key of the
// file opens the backups with it; without that key, another administrator does later.
import { computed, ref, shallowRef, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode, NewTotp } from "../api.js";
import { isCodeError } from "../components/code-error.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { NewPasswordFieldsApi, TotpSetupApi } from "../components/exposed.js";
import NewPasswordFields from "../components/NewPasswordFields.vue";
import { useRecoverJourney } from "../components/recover-journey.js";
import BackupPassword from "../components/visit/BackupPassword.vue";
import CompareWays from "../components/visit/CompareWays.vue";
import TotpSetup from "../components/visit/TotpSetup.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { type WayIn, wayOptions } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import { type FileDropApi, UiBanner, UiButton, UiFileDrop, UiRadioGroup } from "../kit/index.js";
import {
  giveFile,
  holdsMasterKey,
  recoverWithAnotherPasskey,
  recoverWithBackupPassword,
  recoverWithPasskey,
  recoverWithPassword,
  startRecoveryTotp,
} from "../keys/recovery.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const journey = useRecoverJourney();
const way = ref<WayIn>("passkey");
const page = ref<"form" | "totp" | "backup-password">("form");
const busy = ref(false);
const error = ref<ErrorCode>();
const opensBackups = ref(holdsMasterKey());
// Not named "password": the template would take the variable below for its ref.
const passwordFields = useTemplateRef<NewPasswordFieldsApi>("newPassword");
const totpSetup = useTemplateRef<TotpSetupApi>("totpSetup");
const file = useTemplateRef<FileDropApi>("file");
const totp = shallowRef<NewTotp>();
let password: string | undefined;

const options = computed(() => wayOptions(t));
const SUBMIT = {
  passkey: "visit.account.createPasskey",
  totp: "visit.account.setUpTotp",
  password: "visit.continue",
} as const;
/** The quarter of an hour is over: only another code of the file goes further. */
const late = computed(() => error.value === "confirmation_required");
const general = computed(() => (late.value || isCodeError(error.value) ? undefined : error.value));
/** Pitrus has a master key that this browser was not given: the file may still open the backups. */
const mayGiveFile = computed(() => !opensBackups.value && state.installation?.masterKey !== "missing");
const words = computed(() =>
  page.value === "totp"
    ? { title: t("visit.totp.title"), lead: t("visit.totp.lead") }
    : { title: t("recover.way.title"), lead: t("recover.way.lead") },
);
const facts = computed(() => [
  { title: t("recover.way.minutes"), text: t("recover.way.minutesText") },
  { title: t("recover.way.former"), text: t("recover.way.formerText") },
  {
    title: t("recover.way.backups"),
    text: opensBackups.value ? t("recover.way.backupsText") : t("recover.way.backupsClosed"),
  },
]);

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
    // The code waited too long: the password starts again, with a new secret.
    if (error.value === "ceremony_expired") page.value = "form";
  } finally {
    busy.value = false;
  }
}

async function done(): Promise<void> {
  password = undefined;
  passwordFields.value?.clear();
  await refresh();
  await router.push({ name: "recover-done" });
}

async function takeFile(): Promise<void> {
  const text = await file.value?.read();
  if (text === undefined) return;
  await giveFile(text);
  file.value?.clear();
  opensBackups.value = true;
}

async function withPasskey(): Promise<void> {
  if ((await recoverWithPasskey()) === "password_needed") {
    page.value = "backup-password";
    return;
  }
  await done();
}

async function withPassword(chosen: string): Promise<void> {
  if (way.value === "totp") {
    totp.value = await startRecoveryTotp();
    password = chosen;
    page.value = "totp";
    return;
  }
  await recoverWithPassword(chosen);
  await done();
}

async function submit(): Promise<void> {
  const chosen =
    way.value === "passkey"
      ? undefined
      : passwordFields.value?.take({ name: state.session?.account.name ?? "", host: location.hostname });
  if (way.value !== "passkey" && chosen === undefined) return;
  await run(async () => {
    await takeFile();
    await (chosen === undefined ? withPasskey() : withPassword(chosen));
  });
}

function submitCode(): Promise<void> {
  return run(async () => {
    if (password === undefined) return;
    await recoverWithPassword(password, totpSetup.value?.read() ?? "");
    await done();
  });
}

function backToForm(): void {
  password = undefined;
  totp.value = undefined;
  error.value = undefined;
  page.value = "form";
}

const another = async () => (await recoverWithAnotherPasskey()) !== "password_needed";
</script>

<template>
  <BackupPassword
    v-if="page === 'backup-password'"
    :guest="false"
    :protect="recoverWithBackupPassword"
    :another="another"
    :journey="{ ...journey, current: 2 }"
    @done="done"
  />
  <VisitPage v-else :current="2" :journey="journey" v-bind="words" :facts="facts">
    <form v-show="page === 'form'" class="form way" data-testid="recover-way" @submit.prevent="submit">
      <UiRadioGroup v-model="way" :label="t('recover.way.question')" :options="options" variant="cards" />
      <div><CompareWays /></div>
      <div v-if="way !== 'passkey'" class="way__password">
        <NewPasswordFields
          ref="newPassword"
          :label="t('visit.account.passwordLabel')"
          :hint="t('recover.way.passwordHint')"
          :again="t('visit.account.again')"
        />
      </div>
      <div v-if="mayGiveFile" class="stack-sm" data-testid="give-file">
        <p class="muted">{{ t("recover.way.noKey") }}</p>
        <UiFileDrop ref="file" :label="t('recover.way.noKeyField')" accept=".txt,text/plain" />
      </div>
      <UiBanner v-if="late" announce data-testid="recovery-late">
        {{ t("recover.way.late") }}
        <template #action>
          <RouterLink :to="{ name: 'recover' }">{{ t("recover.way.again") }}</RouterLink>
        </template>
      </UiBanner>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :icon="way === 'passkey' ? 'key' : undefined" :loading="busy">
          {{ t(SUBMIT[way]) }}
        </UiButton>
      </div>
    </form>
    <form v-if="page === 'totp' && totp" class="form" data-testid="new-totp" @submit.prevent="submitCode">
      <TotpSetup ref="totpSetup" :totp="totp" :error="error" />
      <UiBanner v-if="late" announce>
        {{ t("recover.way.late") }}
        <template #action>
          <RouterLink :to="{ name: 'recover' }">{{ t("recover.way.again") }}</RouterLink>
        </template>
      </UiBanner>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("visit.continue") }}</UiButton>
        <UiButton variant="ghost" :disabled="busy" @click="backToForm">{{ t("visit.back") }}</UiButton>
      </div>
    </form>
  </VisitPage>
</template>

<style scoped>
.way {
  gap: 20px;
}

.way__password {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
}
</style>
