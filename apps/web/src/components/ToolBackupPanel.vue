<script setup lang="ts">
// The tool backups on the overview (docs/adr/0032): their state, their 14 days from the journal the server keeps of
// them, the last and the next, the size of the last; a day opens onto each backup of its 24 hours and why it was made,
// with a backup on demand. They begin once the master key certified this installation's interface key: right after the
// first visit, or here, with the master key unlocked by a passkey or provided as its file.
import { parsePublicKey, type PrivateKey } from "@pitrus/core";
import { computed, ref, useTemplateRef } from "vue";

import { api, type ErrorCode } from "../api.js";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import {
  type Day as BarDay,
  formatDuration,
  type TableColumn,
  UiButton,
  UiDayBand,
  UiDayBar,
  UiIconButton,
  UiRelativeTime,
  UiStatus,
  UiTable,
} from "../kit/index.js";
import { readMasterKey } from "../keys/master-key-file.js";
import { unlockKeys } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { state } from "../session.js";
import { certifyThisInterface, toolBackupApi, type ToolBackupAttempt, type ToolBackupStatus } from "../tool-backup.js";
import { DAY_TONES, type Day, dayToShow, toolBackupDays } from "./days.js";
import ErrorMessage from "./ErrorMessage.vue";
import type { MasterKeyInputApi } from "./exposed.js";
import MasterKeyInput from "./MasterKeyInput.vue";

const props = defineProps<{ status: ToolBackupStatus; journal: ToolBackupAttempt[] }>();
const emit = defineEmits<{ changed: [status?: ToolBackupStatus] }>();
const { t, locale } = useTexts();
const busy = ref(false);
const providing = ref(false);
const error = ref<ErrorCode>();
const input = useTemplateRef<MasterKeyInputApi>("input");

const waitsForStorage = computed(() => props.status.missing.includes("storage"));
const waitsForCertificate = computed(
  () => props.status.missing.includes("certificate") && !props.status.missing.includes("master-key"),
);

async function backUpNow(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    emit("changed", (await toolBackupApi.run()).status);
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function masterPublicKey() {
  const masterKey = (await api.keys()).masterKey;
  if (masterKey === null) throw new Error("No master key.");
  return parsePublicKey(masterKey.publicKey);
}

async function certify(key: () => Promise<PrivateKey | undefined>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const masterKey = await key();
    if (masterKey === undefined) {
      // No copy is sealed for this administrator: the file opens it.
      providing.value = true;
      return;
    }
    await certifyThisInterface(masterKey);
    input.value?.clear();
    providing.value = false;
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

function certifyWithPasskey(): Promise<void> {
  return certify(async () => (await unlockKeys()).masterKey(await masterPublicKey()));
}

function certifyWithFile(): Promise<void> {
  return certify(async () => readMasterKey((await input.value?.read()) ?? "", await masterPublicKey()));
}

const clock = computed(
  () => new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
);
const shortDate = computed(() => new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short" }));
const longDate = computed(
  () => new Intl.DateTimeFormat(locale.value, { weekday: "long", day: "numeric", month: "long" }),
);
const capital = (text: string) => text.charAt(0).toLocaleUpperCase(locale.value) + text.slice(1);

const days = computed(() =>
  toolBackupDays(props.journal, props.status.failingSince, new Date(), {
    clock: (time) => clock.value.format(time),
    day: (time) => shortDate.value.format(time),
    dayTime: (time) =>
      new Intl.DateTimeFormat(locale.value, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(time),
    duration: (milliseconds) => formatDuration(milliseconds, locale.value),
  }),
);
// Open at first while the backups fail, on the day that shows why.
const open = ref(props.status.failingSince !== null);
const chosen = ref<string>();
const day = computed<Day | undefined>(
  () => days.value[chosen.value === undefined ? dayToShow(days.value) : Number(chosen.value)],
);

function said(value: { key: MessageKey; values?: Readonly<Record<string, string | number>> }): string {
  return t(value.key, value.values === undefined ? undefined : { ...value.values });
}

const barDays = computed<BarDay[]>(() =>
  days.value.map((entry, index) => {
    const label = t("kit.labelValue", { label: shortDate.value.format(entry.start), value: said(entry.state) });
    return {
      key: String(index),
      tone: DAY_TONES[entry.kind] === "gone" ? "none" : DAY_TONES[entry.kind],
      label,
      tip: label,
    };
  }),
);

function pick(value: string | undefined): void {
  if (value === undefined) return;
  chosen.value = value;
  open.value = true;
}

function dayTone(entry: Day | undefined): "ok" | "warn" | "err" | "none" {
  const tone = DAY_TONES[entry?.kind ?? "out"];
  return tone === "gone" ? "none" : tone;
}

const columns = computed<TableColumn[]>(() => [
  { key: "data", label: t("toolBackup.data") },
  { key: "state", label: t("toolBackup.state") },
  { key: "days", label: t("monitoring.days") },
  { key: "last", label: t("toolBackup.last") },
  { key: "next", label: t("toolBackup.next") },
  { key: "size", label: t("toolBackup.size") },
  { key: "open", label: t("monitoring.openColumn"), hideLabel: true, align: "end" },
]);
const rows = [{ id: "pitrus" }];
const toggleLabel = computed(() => t(open.value ? "toolBackup.closeDetail" : "toolBackup.openDetail"));

/** A size in bytes, in the largest binary unit that keeps a number of one or more. */
function size(bytes: number): string {
  const units = ["bytes", "kibibytes", "mebibytes", "gibibytes", "tebibytes"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown = new Intl.NumberFormat(locale.value, { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(value);
  return t(`monitoring.sizes.${units[unit] ?? "bytes"}`, { size: shown });
}
</script>

<template>
  <section id="tool-backup" class="tool-backup" aria-labelledby="tool-backup-title" data-testid="tool-backup">
    <div class="tool-backup__head">
      <h2 id="tool-backup-title" class="tool-backup__title">{{ t("toolBackup.title") }}</h2>
      <span class="subtle small">{{ t("toolBackup.aside") }}</span>
    </div>

    <div v-if="waitsForStorage || waitsForCertificate" class="frame">
      <p v-if="waitsForStorage" class="frame__line">
        <span>{{ t("toolBackup.waitsForStorage") }}</span>
        <RouterLink :to="{ name: 'settings', hash: '#storage' }" class="frame__action">
          {{ t("toolBackup.storageAction") }}
        </RouterLink>
      </p>
      <!-- The certification needs no storage: it is offered as soon as the master key exists. -->
      <div v-if="waitsForCertificate" class="frame__certify">
        <p>{{ t("toolBackup.waitsForCertificate") }}</p>
        <form v-if="providing" class="form" @submit.prevent="certifyWithFile">
          <MasterKeyInput ref="input" name="tool-backup-master-key" />
          <ErrorMessage :code="error" />
          <div class="actions">
            <UiButton type="submit" variant="primary" :loading="busy">{{ t("toolBackup.certify") }}</UiButton>
          </div>
        </form>
        <template v-else>
          <ErrorMessage :code="error" />
          <div class="actions">
            <UiButton
              v-if="state.installation?.masterKey === 'kept'"
              variant="primary"
              :loading="busy"
              data-testid="tool-backup-certify"
              @click="certifyWithPasskey"
            >
              {{ t("toolBackup.certify") }}
            </UiButton>
            <UiButton
              :variant="state.installation?.masterKey === 'kept' ? 'secondary' : 'primary'"
              @click="providing = true"
            >
              {{ t("toolBackup.certifyWithFile") }}
            </UiButton>
          </div>
        </template>
      </div>
    </div>

    <UiTable
      v-else
      framed
      :caption="t('toolBackup.title')"
      :columns="columns"
      :rows="rows"
      :row-key="(row) => row.id"
      :opened="() => open"
    >
      <template #cell-data>
        <span class="name">
          <strong>{{ t("app.name") }}</strong>
          <span class="muted small">{{ t("toolBackup.thisInstallation") }}</span>
        </span>
      </template>
      <template #cell-state>
        <UiStatus v-if="status.failingSince" tone="err" data-testid="tool-backup-state">
          <span class="err-text">{{ t("toolBackup.failingShort") }}</span>
        </UiStatus>
        <UiStatus v-else-if="status.lastSuccessAt" data-testid="tool-backup-state">{{
          t("toolBackup.upToDate")
        }}</UiStatus>
        <UiStatus v-else tone="none" data-testid="tool-backup-state">{{ t("toolBackup.none") }}</UiStatus>
      </template>
      <template #cell-days>
        <span class="bar">
          <UiDayBar
            :model-value="open ? String(days.indexOf(day as Day)) : undefined"
            :label="t('toolBackup.daysLabel')"
            :days="barDays"
            @update:model-value="pick"
          />
        </span>
      </template>
      <template #cell-last>
        <span v-if="status.lastSuccessAt" :class="{ 'err-text': status.failingSince }">
          <UiRelativeTime :time="status.lastSuccessAt" />
        </span>
        <span v-else class="muted">{{ t("toolBackup.never") }}</span>
      </template>
      <template #cell-next>
        <span v-if="status.running">{{ t("toolBackup.running") }}</span>
        <UiRelativeTime v-else-if="status.nextAt" :time="status.nextAt" />
        <span v-else class="muted">{{ t("toolBackup.never") }}</span>
      </template>
      <template #cell-size>
        <span v-if="status.size != null" class="mono small nowrap">{{ size(status.size) }}</span>
      </template>
      <template #cell-open>
        <UiIconButton
          :icon="open ? 'chevronUp' : 'chevronDown'"
          :label="toggleLabel"
          :aria-expanded="open"
          @click="open = !open"
        />
      </template>
      <template #detail>
        <div class="detail">
          <div v-if="day">
            <div class="detail__head">
              <p class="detail__title">{{ capital(longDate.format(day.start)) }}</p>
              <UiStatus :tone="dayTone(day)"
                ><span class="muted">{{ said(day.state) }}</span></UiStatus
              >
            </div>
            <UiDayBand :label="said(day.state)" :parts="[...day.parts]" />
            <ul class="lines">
              <li v-for="(line, index) in day.lines" :key="index">
                <span :class="['ui-dot', `ui-dot--${line.tone}`, 'lines__dot']" aria-hidden="true" />
                {{ said(line) }}
              </li>
            </ul>
            <p v-if="status.beforeUpgradePending" class="muted small">{{ t("toolBackup.beforeUpgrade") }}</p>
          </div>
          <div>
            <p class="subtle small detail__label">{{ t("toolBackup.content") }}</p>
            <p class="muted small">{{ t("toolBackup.contentText") }}</p>
          </div>
          <div class="detail__actions">
            <UiButton
              size="sm"
              icon="refresh"
              :loading="busy || status.running"
              data-testid="tool-backup-run"
              @click="backUpNow"
            >
              {{ t("toolBackup.backUpNow") }}
            </UiButton>
            <ErrorMessage :code="error" />
          </div>
        </div>
      </template>
    </UiTable>
  </section>
</template>

<style scoped>
.tool-backup {
  margin-top: 40px;
}

.nowrap {
  white-space: nowrap;
}

.tool-backup__head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 14px;
}

.tool-backup__title {
  font-size: 15px;
  font-weight: 600;
}

.frame {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.frame__line {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 20px;
  font-size: 13px;
  color: var(--muted);
}

.frame__action {
  font-weight: 500;
  text-decoration: none;
}

.frame__certify {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px;
}

.frame__line + .frame__certify {
  border-top: 1px solid var(--line);
}

.name {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}

.name strong {
  font-size: 14px;
  font-weight: 500;
}

.err-text {
  color: var(--err);
}

.bar {
  display: block;
  width: 252px;
}

.detail {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto;
  gap: 40px;
}

.detail__head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.detail__title {
  font-size: 13px;
  font-weight: 600;
}

.detail__label {
  margin-bottom: 8px;
}

.detail__actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.lines {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}

.lines li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  line-height: 24px;
}

.lines__dot {
  width: 5px;
  height: 5px;
}
</style>
