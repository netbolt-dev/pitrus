<script setup lang="ts">
// What the monitoring of the server found at its last round (docs/adr/0023-monitoring.md), on a computer: four figures,
// the failures the interface finds, with each full backup older than its schedule allows, and the protected databases
// grouped by server, each with its 14 days, at the hour of this device; a day opens onto its 24 hours. The failures an
// agent finds go from the agent to the alert channel: its state does not carry them, so this screen never says that
// there are none, only that none was found.
import { computed, ref } from "vue";

import type { AgentSummary, ErrorCode, Monitoring, WatchedAgent, WatchedDatabase } from "../api.js";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import {
  relativeTime,
  type Day as BarDay,
  formatDuration,
  type TableColumn,
  UiButton,
  UiDayBand,
  UiDayBar,
  UiEmptyState,
  UiIcon,
  UiIconButton,
  UiRelativeTime,
  UiStat,
  UiStatus,
  UiTable,
  UiText,
  UiTooltip,
} from "../kit/index.js";
import { DAY_TONES, type Day, databaseDays, dayToShow } from "./days.js";
import ErrorMessage from "./ErrorMessage.vue";
import { type Failure, figuresOf, restorableMinutes, serverOf, stateOf, type Watched } from "./overview.js";

const props = defineProps<{
  monitoring: Monitoring;
  watched: Watched[];
  failures: Failure[];
  agents: AgentSummary[];
  error?: ErrorCode | undefined;
}>();
const { t, locale, server } = useTexts();

const LEGEND = [
  { tone: "ok", key: "monitoring.legend.ok" },
  { tone: "warn", key: "monitoring.legend.gap" },
  { tone: "err", key: "monitoring.legend.none" },
  { tone: "none", key: "monitoring.legend.out" },
  { tone: "gone", key: "monitoring.legend.gone" },
] as const satisfies readonly { tone: BarDay["tone"]; key: MessageKey }[];

const now = computed(() => new Date(props.monitoring.checkedAt ?? Date.now()));
const clock = computed(
  () => new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
);
const shortDate = computed(() => new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short" }));
const longDate = computed(
  () => new Intl.DateTimeFormat(locale.value, { weekday: "long", day: "numeric", month: "long" }),
);
const formats = computed(() => ({
  clock: (time: Date) => clock.value.format(time),
  day: (time: Date) => shortDate.value.format(time),
  dayTime: (time: Date) =>
    new Intl.DateTimeFormat(locale.value, {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(time),
  duration: (milliseconds: number) => formatDuration(milliseconds, locale.value),
}));
const time = (iso: string) => clock.value.format(new Date(iso));
const capital = (text: string) => text.charAt(0).toLocaleUpperCase(locale.value) + text.slice(1);

/** How long ago a full backup was made, in days past a day: short enough for its cell ("7 d ago"). */
function ago(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return relativeTime(new Date(iso), { locale: locale.value });
  return new Intl.RelativeTimeFormat(locale.value, { numeric: "always", style: "narrow" }).format(-days, "day");
}

function overdueText(iso: string): string {
  return t("monitoring.latestFullBackupOverdue", { time: ago(iso) });
}

/** The 14 days of each database, by its key. */
const days = computed(() => {
  const byKey = new Map<string, Day[]>();
  for (const entry of props.watched) {
    byKey.set(
      key(entry),
      databaseDays(
        {
          window: entry.database.window,
          fullBackups:
            entry.database.fullBackups ?? (entry.database.latestFullBackup ? [entry.database.latestFullBackup] : []),
          protectedFrom: entry.summary?.createdAt,
          silent: entry.agent.silent,
          released: entry.database.released,
        },
        now.value,
        formats.value,
      ),
    );
  }
  return byKey;
});

function key(entry: Watched): string {
  return `${entry.agent.agent}/${entry.database.database}`;
}

const opened = ref<string>();
const chosen = ref<Record<string, string>>({});

function daysOf(entry: Watched): Day[] {
  return days.value.get(key(entry)) ?? [];
}

function said(value: { key: MessageKey; values?: Readonly<Record<string, string | number>> }): string {
  return t(value.key, value.values === undefined ? undefined : { ...value.values });
}

function barDays(entry: Watched): BarDay[] {
  return daysOf(entry).map((day, index) => {
    const label = t("kit.labelValue", { label: shortDate.value.format(day.start), value: said(day.state) });
    return { key: String(index), tone: DAY_TONES[day.kind], label, tip: label };
  });
}

function dayIndex(entry: Watched): number {
  const picked = chosen.value[key(entry)];
  return picked === undefined ? dayToShow(daysOf(entry)) : Number(picked);
}

function pick(entry: Watched, day: string | undefined): void {
  if (day === undefined) return;
  chosen.value = { ...chosen.value, [key(entry)]: day };
  opened.value = key(entry);
}

function toggle(entry: Watched): void {
  opened.value = opened.value === key(entry) ? undefined : key(entry);
}

const figures = computed(() => figuresOf(props.watched, props.failures));

const columns = computed<TableColumn[]>(() => [
  { key: "database", label: t("monitoring.database") },
  { key: "state", label: t("monitoring.stateColumn") },
  { key: "days", label: t("monitoring.days") },
  { key: "latestFullBackup", label: t("monitoring.latestFullBackup") },
  { key: "uploads", label: t("monitoring.uploads") },
  { key: "retainedLog", label: t("monitoring.retainedLog") },
  { key: "open", label: t("monitoring.openColumn"), hideLabel: true, align: "end" },
]);

/** A size in bytes, in the binary unit of the agent's threshold (1 GiB), the largest that keeps a number of one or more. */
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

function lag(seconds: number): string {
  return formatDuration(seconds * 1000, locale.value);
}

/** The server of an agent's group, and how it last wrote. */
function groupOf(entry: Watched): string {
  return entry.agent.agent;
}

function agentOf(agent: string): WatchedAgent | undefined {
  return props.monitoring.agents.find((entry) => entry.agent === agent);
}

function serverName(agent: string): string | undefined {
  const name = serverOf(agent, props.agents);
  return name === undefined ? undefined : server(name);
}

/**
 * What the backups still wait for, of the storage and the master key. A round that found one missing, run before it was
 * set, says nothing more: the first check is then still to come.
 */
const waiting = computed<MessageKey>(() => {
  if (props.monitoring.status === "not-configured") {
    const storage = props.monitoring.missing.includes("storage");
    const masterKey = props.monitoring.missing.includes("master-key");
    if (storage && masterKey) return "monitoring.notConfigured";
    if (storage) return "monitoring.notConfiguredStorage";
    if (masterKey) return "monitoring.notConfiguredMasterKey";
  }
  if (props.monitoring.attemptedAt === null || props.monitoring.status === "not-configured") {
    return "monitoring.firstCheck";
  }
  return "monitoring.noAgent";
});

function restoreText(database: WatchedDatabase): string {
  const restore = database.restore;
  if (restore === null) return t("monitoring.restoreUnchecked");
  switch (restore.refusal) {
    case null:
      return t("monitoring.restoreReady", { time: time(restore.checkedAt) });
    case "unreadable-startup":
      return t("monitoring.restoreUnreadableStartup");
    case "detached":
      return t("monitoring.restoreDetached");
  }
}

/** Its engine and version, as the registry knows them, or as its newest chain records them. */
function engineOf(entry: Watched): string | undefined {
  const engine = entry.summary?.engineName ?? entry.database.engine?.name;
  const version = entry.summary?.version ?? entry.database.engine?.version;
  return engine === undefined || version === undefined ? undefined : t("databases.engineVersion", { engine, version });
}

function dayTone(day: Day | undefined): "ok" | "warn" | "err" | "none" {
  const tone = DAY_TONES[day?.kind ?? "out"];
  return tone === "gone" ? "none" : tone;
}

function shown(entry: Watched): Day | undefined {
  return daysOf(entry)[dayIndex(entry)];
}

function dayState(entry: Watched): string {
  const day = shown(entry);
  return day === undefined ? "" : said(day.state);
}

function toggleLabel(entry: Watched): string {
  return t(opened.value === key(entry) ? "monitoring.closeDetail" : "monitoring.openDetail", { name: entry.label });
}

function silentSince(agent: string): string {
  const lastChange = agentOf(agent)?.lastChange;
  return lastChange === undefined ? "" : t("monitoring.silentSince", { time: time(lastChange) });
}
</script>

<template>
  <div class="monitoring">
    <ErrorMessage :code="error" />

    <div v-if="monitoring.checkedAt && watched.length > 0" class="ui-stats ui-stats--framed">
      <UiStat
        :label="t('monitoring.figures.databases')"
        :value="String(figures.databases)"
        :detail="
          figures.servers === 1
            ? t('monitoring.figures.serverOne')
            : t('monitoring.figures.servers', { count: figures.servers })
        "
      />
      <UiStat
        :label="t('monitoring.figures.restorable')"
        :value="t('monitoring.figures.outOf', { count: figures.restorable, total: figures.databases })"
        :detail="
          figures.stops === undefined
            ? t('monitoring.figures.untilNow')
            : figures.stops.at === null
              ? t('monitoring.figures.nothing', { name: figures.stops.name })
              : t('monitoring.figures.stops', { name: figures.stops.name, time: time(figures.stops.at) })
        "
      />
      <UiStat
        :label="t('monitoring.alertsTitle')"
        :value="String(figures.failures)"
        :tone="figures.failures > 0 ? 'err' : undefined"
        :detail="
          figures.failingSince === null
            ? t('monitoring.figures.noneFound')
            : t('monitoring.figures.since', { time: time(figures.failingSince) })
        "
      />
      <UiStat
        :label="t('monitoring.figures.oldest')"
        :value="figures.oldest ? shortDate.format(new Date(figures.oldest.at)) : t('monitoring.figures.notYet')"
        :detail="
          figures.oldest
            ? t('monitoring.figures.oldestOf', { name: figures.oldest.name, time: time(figures.oldest.at) })
            : undefined
        "
      />
    </div>

    <section v-if="failures.length > 0" class="block" aria-labelledby="failures-title">
      <div class="block__head">
        <h2 id="failures-title" class="block__title">{{ t("monitoring.alertsTitle") }}</h2>
        <span class="subtle small">{{ failures.length }}</span>
      </div>
      <div class="frame">
        <ul class="failures" data-testid="failures">
          <li v-for="failure in failures" :key="failure.id" class="failure">
            <span :class="['ui-dot', `ui-dot--${failure.tone}`, 'failure__dot']" aria-hidden="true" />
            <div class="failure__words">
              <p class="failure__title">{{ said(failure.title) }}</p>
              <p class="failure__text">{{ said(failure.text) }}</p>
            </div>
            <span v-if="failure.since" class="subtle small failure__since"
              ><UiRelativeTime :time="failure.since"
            /></span>
          </li>
        </ul>
        <div v-if="!monitoring.alertChannelSet" class="frame__foot">
          <UiIcon name="bell" :size="14" />
          <span>{{ t("monitoring.noChannel") }}</span>
          <RouterLink :to="{ name: 'settings', hash: '#alerts' }" class="frame__action">{{
            t("overview.nextAlert")
          }}</RouterLink>
        </div>
      </div>
    </section>

    <section class="block" aria-labelledby="databases-title">
      <div class="block__head">
        <h2 id="databases-title" class="block__title">{{ t("monitoring.title") }}</h2>
        <span v-if="monitoring.checkedAt && watched.length > 0" class="subtle small">
          {{
            figures.restorable < figures.databases
              ? t("monitoring.figures.restorableAside", { count: figures.restorable, total: figures.databases })
              : figures.servers === 1
                ? t("monitoring.figures.asideOne", { count: figures.databases })
                : t("monitoring.figures.aside", { count: figures.databases, servers: figures.servers })
          }}
        </span>
      </div>

      <UiEmptyState
        v-if="!monitoring.checkedAt || watched.length === 0"
        icon="database"
        :title="t('monitoring.noDatabase')"
        :text="t(waiting)"
      >
        <UiButton v-if="monitoring.agents.length === 0" icon="plus" :to="{ name: 'databases' }">
          {{ t("monitoring.protectFirst") }}
        </UiButton>
      </UiEmptyState>

      <UiTable
        v-else
        framed
        class="databases"
        :caption="t('monitoring.title')"
        :columns="columns"
        :rows="watched"
        :row-key="key"
        :row-attributes="(entry) => ({ 'data-database': entry.database.database })"
        :group-of="groupOf"
        :opened="(entry) => opened === key(entry)"
      >
        <template #group="{ group }">
          <span class="group">
            <UiIcon name="agent" :size="14" class="subtle" />
            <strong v-if="serverName(group)">{{ serverName(group) }}</strong>
            <span class="mono muted small">{{ group }}</span>
            <span v-if="agentOf(group)?.silent" class="group__state">
              <UiStatus tone="err">
                <span class="err-text">
                  {{ agentOf(group)?.stateWritten === null ? t("monitoring.neverWrote") : silentSince(group) }}
                </span>
              </UiStatus>
            </span>
            <span v-else-if="agentOf(group)?.stateWritten" class="group__state">
              <UiStatus>
                <span class="muted">
                  <UiText text="monitoring.stateWritten">
                    <template #time><UiRelativeTime :time="agentOf(group)?.stateWritten ?? ''" /></template>
                  </UiText>
                </span>
              </UiStatus>
            </span>
          </span>
        </template>
        <template #cell-database="{ row }">
          <span class="name">
            <strong>{{ row.name }}</strong>
            <span v-if="engineOf(row)" class="muted small">{{ engineOf(row) }}</span>
          </span>
          <span v-if="row.place" class="place subtle small" data-testid="place">{{ row.place }}</span>
        </template>
        <template #cell-state="{ row }">
          <UiStatus :tone="stateOf(row).tone">{{ t(stateOf(row).key) }}</UiStatus>
        </template>
        <template #cell-days="{ row }">
          <span class="bar">
            <UiDayBar
              :model-value="opened === key(row) ? String(dayIndex(row)) : undefined"
              :label="t('monitoring.daysOf', { name: row.label })"
              :days="barDays(row)"
              @update:model-value="(day) => pick(row, day)"
            />
          </span>
        </template>
        <template #cell-latestFullBackup="{ row }">
          <span v-if="row.database.window === null && row.database.latestFullBackup === null" class="muted">
            {{ t("monitoring.never") }}
          </span>
          <span
            v-else-if="row.database.latestFullBackup && row.database.warnings.includes('backup-overdue')"
            class="err-text"
            data-warning="backup-overdue"
          >
            <UiTooltip :text="overdueText(row.database.latestFullBackup)">
              <span class="nowrap" tabindex="0">
                {{ ago(row.database.latestFullBackup) }}
                <span class="visually-hidden">{{ overdueText(row.database.latestFullBackup) }}</span>
              </span>
            </UiTooltip>
          </span>
          <UiRelativeTime v-else-if="row.database.latestFullBackup" :time="row.database.latestFullBackup" />
          <span v-else class="muted">{{ t("monitoring.never") }}</span>
        </template>
        <template #cell-uploads="{ row }">
          <span v-if="row.database.uploadLagSeconds === null" class="muted">{{ t("monitoring.unknown") }}</span>
          <UiTooltip v-else-if="row.database.warnings.includes('upload-lag')" :text="t('monitoring.uploadLagTip')">
            <span class="err-text" tabindex="0" data-warning="upload-lag">
              {{ t("monitoring.uploadLag", { lag: lag(row.database.uploadLagSeconds) }) }}
            </span>
          </UiTooltip>
          <span v-else class="muted">{{ t("monitoring.upToDate") }}</span>
        </template>
        <template #cell-retainedLog="{ row }">
          <span v-if="row.database.retainedLogBytes === null" class="muted">{{ t("monitoring.unknown") }}</span>
          <UiTooltip v-else-if="row.database.warnings.includes('log-retained')" :text="t('monitoring.retainedLogTip')">
            <span class="mono small warn-text" tabindex="0" data-warning="log-retained">
              {{ size(row.database.retainedLogBytes) }}
            </span>
          </UiTooltip>
          <span v-else class="mono small muted">{{ size(row.database.retainedLogBytes) }}</span>
        </template>
        <template #cell-open="{ row }">
          <span class="row-actions">
            <UiButton
              v-if="restorableMinutes(row)"
              size="sm"
              icon="restore"
              :aria-label="t('monitoring.restoreName', { name: row.label })"
              :to="{ name: 'restore-database', params: { id: row.database.database } }"
              >{{ t("monitoring.restoreAction") }}</UiButton
            >
            <UiIconButton
              :icon="opened === key(row) ? 'chevronUp' : 'chevronDown'"
              :label="toggleLabel(row)"
              :aria-expanded="opened === key(row)"
              @click="toggle(row)"
            />
          </span>
        </template>
        <template #detail="{ row }">
          <div v-if="shown(row)" class="detail">
            <div>
              <div class="detail__head">
                <p class="detail__title">{{ capital(longDate.format(shown(row)?.start)) }}</p>
                <UiStatus :tone="dayTone(shown(row))">
                  <span class="muted">{{ dayState(row) }}</span>
                </UiStatus>
              </div>
              <UiDayBand :label="dayState(row)" :parts="[...(shown(row)?.parts ?? [])]" />
              <ul class="lines">
                <li v-for="(line, index) in shown(row)?.lines ?? []" :key="index">
                  <span :class="['ui-dot', `ui-dot--${line.tone}`, 'lines__dot']" aria-hidden="true" />
                  {{ said(line) }}
                </li>
              </ul>
            </div>
            <div>
              <p class="subtle small detail__label">{{ t("monitoring.restore") }}</p>
              <UiStatus
                :tone="row.database.restore === null ? 'none' : row.database.restore.refusal === null ? 'ok' : 'err'"
              >
                {{ restoreText(row.database) }}
              </UiStatus>
              <p v-if="row.database.lastUpload" class="subtle small detail__upload">
                <UiText text="monitoring.lastUpload">
                  <template #time><UiRelativeTime :time="row.database.lastUpload" /></template>
                </UiText>
              </p>
            </div>
            <div>
              <UiButton
                v-if="row.summary && (shown(row)?.kind === 'ok' || shown(row)?.kind === 'gap')"
                size="sm"
                icon="restore"
                :to="{ name: 'restore-database', params: { id: row.database.database } }"
              >
                {{ t("monitoring.restoreDay", { day: shortDate.format(shown(row)?.start) }) }}
              </UiButton>
            </div>
          </div>
        </template>
        <template #footer>
          <span v-for="entry in LEGEND" :key="entry.tone" class="legend">
            <span :class="['ui-day-bar__swatch', `ui-day-bar__day--${entry.tone}`]" />{{ t(entry.key) }}
          </span>
          <span class="legend__note">{{ t("monitoring.legend.note") }}</span>
        </template>
      </UiTable>
    </section>
  </div>
</template>

<style scoped>
.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.monitoring {
  display: flex;
  flex-direction: column;
  gap: 40px;
}

.monitoring > .ui-stats--framed {
  margin-top: -16px;
}

.block__head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 14px;
}

.block__title {
  font-size: 15px;
  font-weight: 600;
}

.frame {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.failures {
  margin: 0;
  padding: 0;
  list-style: none;
}

.failure {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px 20px;
}

.failure + .failure {
  border-top: 1px solid var(--line);
}

.failure__dot {
  margin-top: 8px;
}

.failure__words {
  flex: 1;
  min-width: 0;
}

.failure__title {
  font-size: 14px;
  font-weight: 500;
}

.failure__text {
  margin-top: 2px;
  font-size: 13px;
  color: var(--muted);
}

.failure__since {
  margin-top: 2px;
  white-space: nowrap;
}

.frame__foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
  border-radius: 0 0 10px 10px;
  background: var(--raised);
  font-size: 13px;
  color: var(--muted);
}

.frame__action {
  margin-left: auto;
  font-weight: 500;
  white-space: nowrap;
  text-decoration: none;
}

.group {
  display: flex;
  align-items: center;
  gap: 10px;
}

.group__state {
  margin-left: auto;
}

.name {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
}

.place {
  display: block;
  overflow-wrap: anywhere;
}

.name strong {
  font-size: 14px;
  font-weight: 500;
}

.err-text {
  color: var(--err);
}

.warn-text {
  color: var(--warn);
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

.detail__upload {
  margin-top: 6px;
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

.legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend__note {
  margin-left: auto;
}

.nowrap {
  white-space: nowrap;
}
</style>
