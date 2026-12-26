<script setup lang="ts">
// Setting Pitrus up again from its tool backups (docs/adr/0032; docs/guides/recover-the-tool.md), on an installation
// that has no account yet: the setup token, the storage of the backups and the master key, then the backup to restore.
// The token, the secret access key and the master key are read from their fields when the form is sent, never kept in
// Vue's state; the master key never leaves this page.
import { computed, reactive, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { MasterKeyInputApi } from "../components/exposed.js";
import MasterKeyInput from "../components/MasterKeyInput.vue";
import { useTexts } from "../i18n/index.js";
import {
  type ChoiceOption,
  type FieldApi,
  type RadioOption,
  UiBanner,
  UiButton,
  UiCheckbox,
  UiCombobox,
  UiDisclosure,
  UiIcon,
  UiJourney,
  UiRadioGroup,
  UiSecretField,
  UiTextField,
} from "../kit/index.js";
import { readMasterKey } from "../keys/master-key-file.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";
import { findToolBackups, type RestoreCandidates, type RestoreStorage, restoreToolBackup } from "../tool-backup.js";

const { t, dateTime } = useTexts();
const router = useRouter();
const token = useTemplateRef<FieldApi>("token");
const secret = useTemplateRef<FieldApi>("secret");
const masterKeyInput = useTemplateRef<MasterKeyInputApi>("masterKey");
const storage = reactive({
  endpoint: "",
  region: "us-east-1",
  bucket: "",
  prefix: "pitrus",
  pathStyle: true,
  accessKeyId: "",
});
const candidates = ref<RestoreCandidates>();
const chosen = ref("");
const busy = ref(false);
const error = ref<ErrorCode>();
const restored = ref<{ created: string }>();

/** The most recent backups, offered as cards; the older ones in a list that searches. */
const CARDS = 4;
const key = (backup: { interface: string; backup: string }): string => `${backup.interface}/${backup.backup}`;
const cards = computed<RadioOption<string>[]>(() =>
  (candidates.value?.backups ?? []).slice(0, CARDS).map((backup) => ({
    value: key(backup),
    label: dateTime(backup.created),
    // A backup of a later version of Pitrus cannot be read here: the card says so, and it is never chosen first.
    ...(backup.readable ? {} : { note: t("restore.later") }),
    hint: backup.readable
      ? t("restore.madeByInterface", { interface: backup.interface })
      : t("restore.laterHint", { interface: backup.interface }),
  })),
);
const older = computed<ChoiceOption[]>(() =>
  (candidates.value?.backups ?? []).slice(CARDS).map((backup) => ({
    value: key(backup),
    label: dateTime(backup.created),
    // The interface that made it: after a restore, a bucket holds the backups of several.
    meta: backup.readable ? backup.interface : t("restore.laterOf", { interface: backup.interface }),
  })),
);
const olderChosen = computed({
  get: () => (older.value.some((option) => option.value === chosen.value) ? chosen.value : undefined),
  set: (value: string | undefined) => {
    if (value !== undefined) chosen.value = value;
  },
});
const chosenBackup = computed(() => candidates.value?.backups.find((backup) => key(backup) === chosen.value));
const step = computed(() => (restored.value ? 2 : candidates.value && candidates.value.backups.length > 0 ? 1 : 0));
const choosing = computed(() => step.value === 1 && !editing.value);
const editing = ref(false);
const where = computed(() =>
  [storage.endpoint.replace(/^https?:\/\//u, ""), storage.bucket, storage.prefix].join(" / "),
);

/** What every request of the restore sends: read from the fields each time. */
async function inputs(): Promise<{
  setupToken: string;
  storage: RestoreStorage;
  masterKey: Awaited<ReturnType<typeof readMasterKey>>;
}> {
  const masterKey = await readMasterKey((await masterKeyInput.value?.read()) ?? "");
  return {
    setupToken: token.value?.read().trim() ?? "",
    storage: { ...storage, secretAccessKey: secret.value?.read().trim() ?? "" },
    masterKey,
  };
}

async function find(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  candidates.value = undefined;
  try {
    const { setupToken, storage: reached, masterKey } = await inputs();
    candidates.value = await findToolBackups(setupToken, reached, masterKey);
    // The most recent backup this version can read is chosen first, never one of a later version.
    const newest = candidates.value.backups.find((backup) => backup.readable) ?? candidates.value.backups[0];
    chosen.value = newest === undefined ? "" : key(newest);
    editing.value = false;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function restore(): Promise<void> {
  const found = candidates.value;
  const backup = found?.backups.find((candidate) => key(candidate) === chosen.value);
  if (found === undefined || backup === undefined) return;
  busy.value = true;
  error.value = undefined;
  try {
    const { setupToken, storage: reached, masterKey } = await inputs();
    restored.value = await restoreToolBackup(setupToken, reached, masterKey, found, backup);
    token.value?.clear();
    secret.value?.clear();
    masterKeyInput.value?.clear();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function signIn(): Promise<void> {
  await refresh();
  await router.push({ name: "sign-in" });
}
</script>

<template>
  <section class="stack" aria-labelledby="restore-title">
    <UiJourney
      :label="t('restore.journey')"
      :steps="[{ label: t('restore.stepWhere') }, { label: t('restore.stepChoose') }, { label: t('restore.stepDone') }]"
      :current="step"
      class="journey"
    />
    <template v-if="restored">
      <span class="done-icon" aria-hidden="true"><UiIcon name="check" :size="16" /></span>
      <div class="stack-sm">
        <h1 id="restore-title">{{ t("restore.doneTitle") }}</h1>
        <p class="lead" role="status">{{ t("restore.done", { time: dateTime(restored.created) }) }}</p>
      </div>
      <UiButton variant="primary" class="wide" @click="signIn">{{ t("restore.signIn") }}</UiButton>
      <div class="card stack-sm">
        <h2 class="card__title">{{ t("restore.otherAddressTitle") }}</h2>
        <p class="small muted">{{ t("restore.otherAddress") }}</p>
        <ol class="card__list small">
          <li>{{ t("restore.otherAddress1") }}</li>
          <li>{{ t("restore.otherAddress2") }}</li>
          <li>{{ t("restore.otherAddress3") }}</li>
        </ol>
      </div>
    </template>
    <template v-else>
      <div v-show="!choosing" class="stack-sm">
        <h1 :id="choosing ? undefined : 'restore-title'">{{ t("restore.title") }}</h1>
        <p class="lead">{{ t("restore.intro") }}</p>
      </div>
      <p v-if="state.status && !state.status.setupTokenConfigured" class="ui-field__error" role="alert">
        {{ t("setup.tokenMissing") }}
      </p>
      <!-- Kept in the page while a backup is chosen: its secrets are read from its fields at each request. -->
      <form v-else v-show="!choosing" class="form" @submit.prevent="find">
        <UiSecretField ref="token" :label="t('setup.tokenLabel')" :hint="t('setup.tokenHint')" required mono />
        <div class="part stack-sm">
          <h2 class="part__title">{{ t("restore.storageTitle") }}</h2>
          <p class="small muted">{{ t("restore.storageIntro") }}</p>
        </div>
        <UiTextField
          v-model="storage.endpoint"
          :label="t('settings.endpoint')"
          type="url"
          inputmode="url"
          mono
          required
        />
        <div class="form-grid">
          <UiTextField v-model="storage.region" :label="t('settings.region')" mono required />
          <UiTextField v-model="storage.bucket" :label="t('settings.bucket')" mono required />
        </div>
        <UiTextField v-model="storage.prefix" :label="t('settings.prefix')" mono required />
        <UiCheckbox v-model="storage.pathStyle" :label="t('settings.pathStyle')" />
        <UiTextField
          v-model="storage.accessKeyId"
          :label="t('settings.accessKeyId')"
          autocomplete="off"
          mono
          required
        />
        <UiSecretField ref="secret" :label="t('settings.secretAccessKey')" required mono />
        <p class="small subtle">{{ t("restore.retentionReturns") }}</p>
        <div class="part stack-sm">
          <h2 class="part__title">{{ t("restore.masterKeyTitle") }}</h2>
          <p class="small muted">{{ t("restore.masterKeyIntro") }}</p>
        </div>
        <MasterKeyInput ref="masterKey" name="restore-master-key" />
        <p v-if="candidates && candidates.backups.length === 0" role="status" data-testid="restore-none" class="none">
          {{ t("restore.none") }}
        </p>
        <ErrorMessage v-if="!choosing" :code="error" />
        <UiButton type="submit" variant="primary" icon="search" :loading="busy" class="wide">
          {{ t("restore.find") }}
        </UiButton>
        <p class="small muted centered other-way">
          {{ t("restore.nothingToRestore") }}
          <RouterLink :to="{ name: 'setup' }">{{ t("restore.backToSetup") }}</RouterLink>
        </p>
      </form>
      <form v-if="choosing && candidates" class="form" @submit.prevent="restore">
        <h1 id="restore-title">{{ t("restore.chooseTitle") }}</h1>
        <div class="where">
          <UiIcon name="database" :size="14" class="subtle" />
          <span class="mono small where__path">{{ where }}</span>
          <UiButton variant="ghost" size="sm" @click="editing = true">{{ t("restore.edit") }}</UiButton>
        </div>
        <UiRadioGroup v-model="chosen" :label="t('restore.choose')" :options="cards" variant="cards" hide-label />
        <UiCombobox v-if="older.length > 0" v-model="olderChosen" :label="t('restore.older')" :options="older" />
        <p class="small subtle">
          {{ t("restore.chooseHint", { count: candidates.backups.length }) }}
          <span v-if="candidates.refused > 0" data-testid="restore-refused">
            {{ t("restore.refused", { count: candidates.refused }) }}
          </span>
        </p>
        <p v-if="chosenBackup" class="visually-hidden" data-testid="restore-chosen">
          {{ dateTime(chosenBackup.created) }} {{ chosenBackup.interface }}
        </p>
        <UiBanner tone="warn">{{ t("restore.retireHint") }}</UiBanner>
        <UiDisclosure :label="t('restore.why')">
          <p class="small muted">{{ t("restore.retireWhy") }}</p>
        </UiDisclosure>
        <ErrorMessage :code="error" />
        <UiButton type="submit" variant="primary" :loading="busy" class="wide" data-testid="restore-submit">
          {{ t("restore.submit") }}
        </UiButton>
      </form>
    </template>
  </section>
</template>

<style scoped>
.journey {
  margin-bottom: 24px;
}

.wide {
  width: 100%;
  justify-content: center;
}

.centered {
  text-align: center;
}

.part {
  margin-top: 16px;
  padding-top: 24px;
  border-top: 1px solid var(--line);
}

.part__title,
.card__title {
  font-size: 14px;
}

.none {
  color: var(--err);
  font-size: 13px;
}

.other-way {
  margin-top: 8px;
  padding-top: 24px;
  border-top: 1px solid var(--line);
}

.where {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 8px 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}

.where__path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.done-icon {
  display: grid;
  width: 40px;
  height: 40px;
  place-items: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ok) 14%, transparent);
  color: var(--ok);
}

.card {
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
}

.card__list {
  margin: 4px 0 0;
  padding-left: 20px;
}

.card__list li + li {
  margin-top: 4px;
}
</style>
