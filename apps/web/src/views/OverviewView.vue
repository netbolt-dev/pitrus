<script setup lang="ts">
// The overview (docs/adr/0023): what the monitoring found at its last round, the tool backups, and what is left of the
// installation. On a phone, a summary in cards: the state in a word, the failures, a card per database, the tool
// backups in a line; the 14 days and their detail stay on a computer.
import { computed, onMounted, onUnmounted, ref } from "vue";

import {
  type AgentSummary,
  api,
  type DatabaseSummary,
  type ErrorCode,
  type Monitoring,
  type Settings,
} from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import MonitoringPanel from "../components/MonitoringPanel.vue";
import OverviewPhone from "../components/OverviewPhone.vue";
import { failuresOf, watchedDatabases } from "../components/overview.js";
import RetentionNotices from "../components/RetentionNotices.vue";
import ToolBackupPanel from "../components/ToolBackupPanel.vue";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { UiBanner, UiButton, UiIcon, UiPageHeader, UiRelativeTime, UiText, useNarrow } from "../kit/index.js";
import { errorCode } from "../passkeys.js";
import { state } from "../session.js";
import { toolBackupApi, type ToolBackupAttempt, type ToolBackupStatus } from "../tool-backup.js";

/** The server reads the storage every minute; the page asks for what it found as often. */
const REFRESH_EVERY = 60_000;

const { t, locale, server } = useTexts();
const settings = ref<Settings>();
const monitoring = ref<Monitoring>();
const databases = ref<DatabaseSummary[]>([]);
const agents = ref<AgentSummary[]>([]);
const checking = ref(false);
const monitoringError = ref<ErrorCode>();
const toolBackup = ref<ToolBackupStatus>();
const journal = ref<ToolBackupAttempt[]>([]);
const phone = useNarrow();
let timer: ReturnType<typeof setInterval> | undefined;

async function loadMonitoring(): Promise<void> {
  try {
    monitoring.value = await api.monitoring();
    monitoringError.value = undefined;
  } catch (failure) {
    monitoringError.value = errorCode(failure);
  }
}

async function loadRegistry(): Promise<void> {
  const [listed, installed] = await Promise.all([
    api.databases().catch(() => undefined),
    api.agents().catch(() => undefined),
  ]);
  if (listed) databases.value = listed.databases;
  if (installed) agents.value = installed.agents;
}

async function loadToolBackup(status?: ToolBackupStatus): Promise<void> {
  const [shown, attempts] = await Promise.all([
    status ?? toolBackupApi.status().catch(() => toolBackup.value),
    toolBackupApi.journal().catch(() => undefined),
  ]);
  toolBackup.value = shown;
  if (attempts) journal.value = attempts.attempts;
}

async function checkNow(): Promise<void> {
  checking.value = true;
  monitoringError.value = undefined;
  try {
    monitoring.value = await api.checkNow();
  } catch (failure) {
    monitoringError.value = errorCode(failure);
  } finally {
    checking.value = false;
  }
}

onMounted(async () => {
  void loadMonitoring();
  void loadToolBackup();
  void loadRegistry();
  timer = setInterval(() => {
    void loadMonitoring();
    void loadToolBackup();
  }, REFRESH_EVERY);
  settings.value = await api.settings().catch(() => undefined);
});
onUnmounted(() => {
  clearInterval(timer);
});

const watched = computed(() => (monitoring.value ? watchedDatabases(monitoring.value, databases.value) : []));
const failures = computed(() => {
  if (!monitoring.value?.checkedAt) return [];
  const clock = new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const date = new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short" });
  return failuresOf(monitoring.value, watched.value, agents.value, {
    clock: (time) => clock.format(time),
    date: (time) => date.format(time),
    dateTime: (time) =>
      new Intl.DateTimeFormat(locale.value, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(time),
    server,
  });
});

/** A moment of a failure: its time today, its date and time before. */
function since(iso: string): string {
  const time = new Date(iso);
  const today = time.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(locale.value, {
    ...(today ? {} : { day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(time);
}

/** Nothing of the first settings is saved: their page asks for all of them at once (docs/adr/0054). */
const nothingSet = computed(() => settings.value?.platformAccess === null && !settings.value.storage);

/** What is left of the installation: the platform's access, the storage, the alert channel. */
const todo = computed(() => {
  const value = settings.value;
  if (value === undefined) return [];
  const steps: { done: boolean; hash: string; title: string; text: MessageKey }[] = [
    {
      done: value.platformAccess !== null,
      hash: "#access",
      title: t("overview.nextAccess", { platform: value.platform }),
      text: "overview.nextAccessText",
    },
    {
      done: Boolean(value.storage),
      hash: "#storage",
      title: t("overview.nextStorage"),
      text: "overview.nextStorageText",
    },
    {
      done: Boolean(value.alertChannel),
      hash: "#alerts",
      title: t("overview.nextAlert"),
      text: "overview.nextAlertText",
    },
  ];
  return steps.every((step) => step.done) ? [] : steps;
});
const todoDone = computed(() => todo.value.filter((step) => step.done).length);
</script>

<template>
  <div class="overview" data-testid="monitoring">
    <UiPageHeader v-if="!phone" :title="t('overview.title')">
      <template #actions>
        <span v-if="monitoring?.checkedAt" class="subtle small">
          <UiText text="monitoring.checkedAgo">
            <template #time><UiRelativeTime :time="monitoring.checkedAt" /></template>
          </UiText>
        </span>
        <UiButton v-if="settings?.storage !== null" icon="refresh" :loading="checking" @click="checkNow">
          {{ t("monitoring.checkNow") }}
        </UiButton>
      </template>
    </UiPageHeader>

    <div class="banners">
      <UiBanner
        v-if="monitoring?.status === 'storage-unreachable' && monitoring.attemptedAt"
        tone="err"
        announce
        data-testid="storage-unreachable"
      >
        <UiText text="monitoring.storageUnreachable">
          <template #time><UiRelativeTime :time="monitoring.attemptedAt" /></template>
        </UiText>
        <template #action>
          <RouterLink :to="{ name: 'settings', hash: '#storage' }" class="banner-link">
            {{ t("monitoring.storageAction") }}<UiIcon name="chevronRight" :size="14" />
          </RouterLink>
        </template>
      </UiBanner>
      <UiBanner v-if="state.session?.method === 'recovery_code'" announce>
        {{ t("overview.recoveryWarning") }}
        <template #action>
          <RouterLink :to="{ name: 'account' }" class="banner-link">
            {{ t("overview.recoveryAction") }}<UiIcon name="chevronRight" :size="14" />
          </RouterLink>
        </template>
      </UiBanner>
      <RetentionNotices />
      <UiBanner v-if="toolBackup?.failingSince" tone="err" data-testid="tool-backup-failing">
        {{ t("toolBackup.failingBanner", { time: since(toolBackup.failingSince) }) }}
        <template #action>
          <RouterLink :to="{ name: 'overview', hash: '#tool-backup' }" class="banner-link">
            {{ t("toolBackup.failingAction") }}<UiIcon name="chevronRight" :size="14" />
          </RouterLink>
        </template>
      </UiBanner>
    </div>

    <OverviewPhone
      v-if="phone"
      :monitoring="monitoring"
      :watched="watched"
      :failures="failures"
      :tool-backup="toolBackup"
      :busy="checking"
      @check="checkNow"
    />

    <section v-if="todo.length > 0" class="todo" :aria-labelledby="'todo-title'">
      <div class="todo__head">
        <h2 id="todo-title" class="todo__title">{{ t("overview.nextTitle") }}</h2>
        <span class="subtle small">{{ t("overview.nextCount", { done: todoDone, total: todo.length }) }}</span>
        <span class="todo__bar" aria-hidden="true">
          <span class="todo__fill" :style="{ width: `${(todoDone / todo.length) * 100}%` }" />
        </span>
      </div>
      <ul class="todo__list" data-testid="next-steps">
        <li v-for="step in todo" :key="step.hash">
          <RouterLink
            :to="nothingSet ? { name: 'first-settings' } : { name: 'settings', hash: step.hash }"
            :class="['todo__step', { 'todo__step--done': step.done }]"
          >
            <span class="todo__mark" aria-hidden="true">
              <UiIcon v-if="step.done" name="check" :size="12" />
            </span>
            <span class="todo__words">
              <span class="todo__label">{{ step.title }}</span>
              <span class="todo__text">{{ t(step.text) }}</span>
            </span>
            <span v-if="step.done" class="visually-hidden">{{ t("kit.stepDone") }}</span>
            <UiIcon name="chevronRight" :size="16" class="subtle" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <template v-if="!phone">
      <MonitoringPanel
        v-if="monitoring"
        :monitoring="monitoring"
        :watched="watched"
        :failures="failures"
        :agents="agents"
        :error="monitoringError"
      />
      <ErrorMessage v-else :code="monitoringError" />
    </template>
    <ErrorMessage v-else :code="monitoringError" />
  </div>
  <ToolBackupPanel v-if="toolBackup && !phone" :status="toolBackup" :journal="journal" @changed="loadToolBackup" />
</template>

<style scoped>
.overview {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.banners {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.banners:empty {
  display: none;
}

.banner-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text);
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}

.todo {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.todo__head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 20px;
}

.todo__title {
  font-size: 15px;
  font-weight: 600;
}

.todo__bar {
  overflow: hidden;
  width: 120px;
  height: 4px;
  margin-left: auto;
  border-radius: 999px;
  background: var(--hover);
}

.todo__fill {
  display: block;
  height: 100%;
  background: var(--accent-text);
}

.todo__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.todo__step {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  color: var(--text);
  text-decoration: none;
}

.todo__step:hover {
  background: var(--hover);
}

.todo__mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 18px;
  height: 18px;
  border: 1.5px solid var(--line-strong);
  border-radius: 999px;
}

.todo__step--done .todo__mark {
  border-color: var(--ok);
  background: var(--ok);
  color: var(--bg);
}

.todo__words {
  display: flex;
  flex: 1;
  flex-direction: column;
}

.todo__label {
  font-size: 14px;
  font-weight: 500;
}

.todo__step--done .todo__label {
  color: var(--muted);
}

.todo__text {
  font-size: 13px;
  color: var(--muted);
}
</style>
