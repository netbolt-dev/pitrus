<script setup lang="ts">
// The settings, one section each, in the order a first installation takes them: the access to the platform and its
// key, the storage, who deletes old backups, the protection of the history, the alert channel, the security of one's own
// account, which has its pages, the master key, and the version of Pitrus, which has its page. The list beside them says the state of each. Every change asks for
// a confirmation.
import { computed, onMounted, ref } from "vue";

import { api, type ErrorCode, type KeysOverview, type RetentionMode, type Settings } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import AlertSettings from "../components/settings/AlertSettings.vue";
import MasterKeySettings from "../components/settings/MasterKeySettings.vue";
import OldCopiesSettings from "../components/settings/OldCopiesSettings.vue";
import PlatformAccessSettings from "../components/settings/PlatformAccessSettings.vue";
import RetentionSettings from "../components/settings/RetentionSettings.vue";
import StorageSettings from "../components/settings/StorageSettings.vue";
import { weakestOf, WAYS } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import { type Tone, UiButton, UiPageHeader, UiSection, UiSectionNav, UiSkeleton } from "../kit/index.js";
import { errorCode } from "../passkeys.js";
import { state } from "../session.js";

const { t } = useTexts();
const settings = ref<Settings>();
const keys = ref<KeysOverview>();
const error = ref<ErrorCode>();
/** Who deletes old backups, as chosen in its section: saved alone, or with the storage the first time. */
const retention = ref<RetentionMode>("lifecycle_rules");
const keepDays = ref(30);
/**
 * Whether the person changed that choice and has not saved it yet. The settings are read again after each save, once
 * the section says it is saved: a reload that comes back after the person chose again never takes the choice back.
 */
const unsaved = { retention: false, keepDays: false };
const chosenRetention = computed<RetentionMode>({
  get: () => retention.value,
  set: (value) => {
    retention.value = value;
    unsaved.retention = true;
  },
});
const chosenKeepDays = computed<number>({
  get: () => keepDays.value,
  set: (value) => {
    keepDays.value = value;
    unsaved.keepDays = true;
  },
});

async function load(): Promise<void> {
  try {
    [settings.value, keys.value] = await Promise.all([api.settings(), api.keys()]);
    const storage = settings.value.storage;
    if (storage) {
      if (!unsaved.retention) retention.value = storage.retention;
      if (!unsaved.keepDays) keepDays.value = storage.keepDays;
      unsaved.retention = retention.value !== storage.retention;
      unsaved.keepDays = keepDays.value !== storage.keepDays;
    }
  } catch (failure) {
    error.value = errorCode(failure);
  }
}

const MODE_WORDS = {
  sealed: "settings.modeSealed",
  disposable: "settings.modeDisposable",
  manual: "settings.modeManual",
} as const;
const FORMAT_WORDS = {
  discord: "settings.formatDiscord",
  slack: "settings.formatSlack",
  json: "settings.formatJson",
} as const;

interface NavItem {
  id: string;
  label: string;
  state?: string;
  tone?: Tone;
}
const sections = computed<NavItem[]>(() => {
  const saved = settings.value;
  if (saved === undefined) return [];
  const missing = { state: t("settings.stateToEnter"), tone: "warn" as const };
  const storage = saved.storage;
  const items: NavItem[] = [
    {
      id: "access",
      label: t("settings.navAccess", { platform: saved.platform }),
      ...(saved.platformAccess ? { state: t(MODE_WORDS[saved.platformAccess.mode]), tone: "ok" } : missing),
    },
    {
      id: "storage",
      label: t("settings.storageTitle"),
      ...(storage ? { state: t("settings.stateEntered"), tone: "ok" } : missing),
    },
    {
      id: "old-copies",
      label: t("settings.navOldCopies"),
      ...(storage
        ? storage.retention === "keep_everything"
          ? { state: t("settings.stateKeepAll"), tone: "none" }
          : { state: t("settings.stateDays", { days: storage.keepDays }), tone: "ok" }
        : {}),
    },
    {
      id: "retention",
      label: t("settings.navHistory"),
      ...(storage
        ? state.installation?.historyUnprotected
          ? { state: t("settings.stateUnprotected"), tone: "err" }
          : { state: t("settings.stateProtected"), tone: "ok" }
        : {}),
    },
    {
      id: "alerts",
      label: t("settings.alertTitle"),
      ...(saved.alertChannel
        ? { state: t(FORMAT_WORDS[saved.alertChannel.format]), tone: "ok" }
        : { state: t("settings.stateNone"), tone: "none" }),
    },
  ];
  const own = state.installation === undefined ? undefined : weakestOf(state.installation.waysIn);
  items.push({
    id: "security",
    label: t("security.title"),
    ...(own === undefined ? {} : { state: t(WAYS[own].strength), tone: WAYS[own].level === 1 ? "err" : "ok" }),
  });
  const masterKey = keys.value?.masterKey;
  if (masterKey) {
    items.push({
      id: "master-key",
      label: t("settings.masterKeyTitle"),
      state: masterKey.kept ? t("settings.stateSealed") : t("settings.stateProvided"),
      tone: "ok",
    });
  }
  const newer = state.installation?.updateAvailable != null;
  items.push({
    id: "version",
    label: t("update.nav"),
    ...(newer
      ? { state: t("update.available"), tone: "info" }
      : { state: state.installation?.version ?? t("update.fromSources"), tone: "none" }),
  });
  return items;
});

onMounted(load);
</script>

<template>
  <UiPageHeader :title="t('settings.title')" :subtitle="t('settings.confirmHint')" />
  <ErrorMessage :code="error" />
  <div v-if="settings && keys" class="settings">
    <UiSectionNav :label="t('settings.sections')" :items="sections" />
    <div class="settings__sections">
      <PlatformAccessSettings :settings="settings" :key-sealed="keys.platformKeySealed" @changed="load" />
      <StorageSettings :settings="settings" :retention="{ retention, keepDays }" @changed="load" />
      <OldCopiesSettings
        v-model:retention="chosenRetention"
        v-model:keep-days="chosenKeepDays"
        :settings="settings"
        @changed="load"
      />
      <RetentionSettings v-if="settings.storage" :key="JSON.stringify(settings.storage)" />
      <AlertSettings :settings="settings" @changed="load" />
      <UiSection id="security" :title="t('security.title')" :description="t('security.lead')">
        <div class="actions">
          <UiButton size="sm" icon="key" :to="{ name: 'security' }">{{ t("security.open") }}</UiButton>
        </div>
      </UiSection>
      <MasterKeySettings
        v-if="keys.masterKey"
        :master-key="keys.masterKey"
        :uncovered-agents="keys.agentsWithoutRescueCopy"
        @changed="load"
      />
      <UiSection id="version" :title="t('update.title')" :description="t('update.lead')">
        <div class="actions">
          <UiButton size="sm" icon="download" :to="{ name: 'update' }">{{ t("update.open") }}</UiButton>
        </div>
      </UiSection>
    </div>
  </div>
  <UiSkeleton v-else-if="!error" :lines="6" />
</template>

<style scoped>
.settings {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  gap: 40px;
  margin-top: 8px;
  padding-top: 24px;
  border-top: 1px solid var(--line);
}

.settings__sections > :first-child :deep(.ui-section),
.settings__sections > :deep(.ui-section:first-child) {
  padding-top: 0;
  border-top: 0;
}

@media (max-width: 760px) {
  .settings {
    display: block;
    padding-top: 0;
    border-top: 0;
  }
}
</style>
