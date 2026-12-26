<script setup lang="ts">
// The audit log: who did what, and when, newest first, grouped by local day. Filtered by the server, by person
// (nobody signed in included) and by kind of action (docs/architecture.md, audit log), 50 entries at a time.
import { computed, onMounted, ref, watch } from "vue";

import { type AccountRef, api, type AuditEntry, type AuditKind, type ErrorCode, type ProcedureKind } from "../api.js";
import { AUDIT_FAILURES, auditDay, describeEntry } from "../audit.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import {
  type ChoiceOption,
  exactTime,
  type TableColumn,
  UiAvatar,
  UiButton,
  UiEmptyState,
  UiPageHeader,
  UiRelativeTime,
  UiSelect,
  UiSkeleton,
  UiTable,
  UiTooltip,
} from "../kit/index.js";
import { errorCode } from "../passkeys.js";

const { t, dateTime, locale } = useTexts();
const entries = ref<AuditEntry[]>([]);
const next = ref<number | null>(null);
const loaded = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();
/** The people of the whole log, which the filter offers: the accounts, and nobody signed in when the log has it. */
const people = ref<{ accounts: readonly AccountRef[]; nobody: boolean }>({ accounts: [], nobody: false });
/** What a filter takes when it filters nothing: an option's value is never empty (Reka UI keeps "" for no choice). */
const ALL = "all";
/** The filters: ALL, or an account's identifier, or "none" for nobody signed in; ALL, or a kind of action. */
const person = ref(ALL);
const kind = ref(ALL);

const KINDS: Record<AuditKind, MessageKey> = {
  "sign-ins": "audit.kinds.signIns",
  accounts: "audit.kinds.accounts",
  keys: "audit.kinds.keys",
  procedures: "audit.kinds.procedures",
  settings: "audit.kinds.settings",
};

const columns = computed<TableColumn[]>(() => [
  { key: "at", label: t("audit.when") },
  { key: "who", label: t("audit.who") },
  { key: "what", label: t("audit.what") },
  { key: "from", label: t("audit.from") },
]);
const personOptions = computed<ChoiceOption[]>(() => [
  { value: ALL, label: t("audit.all") },
  ...people.value.accounts.map((account) => ({ value: account.id, label: account.name })),
  ...(people.value.nobody ? [{ value: "none", label: t("audit.nobody") }] : []),
]);
const kindOptions = computed<ChoiceOption[]>(() => [
  { value: ALL, label: t("audit.all") },
  ...(Object.keys(KINDS) as AuditKind[]).map((value) => ({ value, label: t(KINDS[value]) })),
]);
const filtered = computed(() => person.value !== ALL || kind.value !== ALL);

async function load(before?: number): Promise<void> {
  busy.value = true;
  try {
    const page = await api.auditLogFiltered(
      {
        account: person.value === ALL ? undefined : person.value,
        kind: kind.value === ALL ? undefined : (kind.value as AuditKind),
      },
      before,
    );
    entries.value = before === undefined ? page.entries : [...entries.value, ...page.entries];
    next.value = page.next;
    if (page.people !== undefined) people.value = page.people;
    loaded.value = true;
    error.value = undefined;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

watch([person, kind], () => load());

function clearFilters(): void {
  person.value = ALL;
  kind.value = ALL;
}

/** The name of a kind of procedure, lowercased to sit inside a sentence of the log. */
function procedureKind(value: unknown): string {
  const keys: Record<ProcedureKind, MessageKey> = {
    "install-agent": "procedure.kindInstall",
    "update-agent": "procedure.kindUpdateAgent",
    activate: "procedure.kindActivate",
    deactivate: "procedure.kindDeactivate",
    restore: "procedure.kindRestore",
    discard: "procedure.kindDiscard",
    "copy-back-check": "procedure.kindCopyBackCheck",
    "copy-back": "procedure.kindCopyBack",
    repoint: "procedure.kindRepoint",
  };
  const key = typeof value === "string" && value in keys ? keys[value as ProcedureKind] : undefined;
  return key === undefined ? "" : t(key).toLocaleLowerCase();
}

function text(entry: AuditEntry): string {
  const { key, values } = describeEntry(entry, dateTime, procedureKind);
  return t(key, values);
}

/** The local day of each entry, and how many entries of it are loaded. */
const days = computed(() => {
  const counts = new Map<string, number>();
  for (const entry of entries.value) {
    const day = auditDay(entry.at);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts;
});

/** The heading of a day: today, yesterday, or its date, with its date beside the first two. */
function dayTitle(day: string): { title: string; date?: string } {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const time = new Date(year, month - 1, date);
  const long = new Intl.DateTimeFormat(locale.value, { weekday: "long", day: "numeric", month: "long" }).format(time);
  const today = auditDay(new Date().toISOString());
  const yesterday = auditDay(new Date(Date.now() - 86_400_000).toISOString());
  if (day === today) return { title: t("audit.today"), date: long };
  if (day === yesterday) return { title: t("audit.yesterday"), date: long };
  return { title: long.charAt(0).toLocaleUpperCase(locale.value) + long.slice(1) };
}

/** How many actions a day holds, once every one of them is loaded: an older day follows, or nothing more is left. */
function dayCount(day: string): string | undefined {
  const last = entries.value.at(-1);
  if (next.value !== null && (last === undefined || auditDay(last.at) === day)) return undefined;
  const count = days.value.get(day) ?? 0;
  return count === 1 ? t("audit.countOne") : t("audit.count", { count });
}

function isToday(iso: string): boolean {
  return auditDay(iso) === auditDay(new Date().toISOString());
}

function clock(iso: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(iso),
  );
}

function exact(iso: string): string {
  return t("kit.exactTime", exactTime(new Date(iso), { locale: locale.value }));
}

onMounted(() => load());
</script>

<template>
  <UiPageHeader :title="t('audit.title')" :subtitle="t('audit.intro')" />
  <div v-if="loaded && (entries.length > 0 || filtered)" class="filters">
    <UiSelect v-model="person" :label="t('audit.person')" :options="personOptions" filter :filter-default="ALL" />
    <UiSelect v-model="kind" :label="t('audit.action')" :options="kindOptions" filter :filter-default="ALL" />
    <UiButton v-if="filtered" variant="ghost" size="sm" @click="clearFilters">{{ t("audit.clearFilters") }}</UiButton>
  </div>
  <ErrorMessage :code="error" />
  <UiSkeleton v-if="!loaded && !error" :lines="6" />
  <UiEmptyState
    v-else-if="loaded && entries.length === 0"
    icon="list"
    :title="filtered ? t('audit.emptyFiltered') : t('audit.empty')"
    :text="filtered ? t('audit.emptyFilteredText') : t('audit.emptyText')"
  />
  <UiTable
    v-else-if="loaded"
    :caption="t('audit.title')"
    :columns="columns"
    :rows="entries"
    :row-key="(entry) => String(entry.id)"
    :row-attributes="(entry) => ({ 'data-action': entry.action })"
    :group-of="(entry) => auditDay(entry.at)"
    :more="next !== null"
    :more-label="t('audit.more', { count: 50 })"
    :busy="busy"
    data-testid="audit-log"
    @more="next !== null && load(next)"
  >
    <template #group="{ group }">
      <span class="day">
        <strong>{{ dayTitle(group).title }}</strong>
        <span v-if="dayTitle(group).date" class="muted">{{ dayTitle(group).date }}</span>
        <span v-if="dayCount(group)" class="day__count muted">{{ dayCount(group) }}</span>
      </span>
    </template>
    <template #cell-at="{ row }">
      <UiRelativeTime v-if="isToday(row.at)" :time="row.at" />
      <UiTooltip v-else :text="exact(row.at)">
        <span class="muted" tabindex="0">{{ clock(row.at) }}</span>
      </UiTooltip>
    </template>
    <template #cell-who="{ row }">
      <span class="who">
        <UiAvatar :name="row.account?.name ?? ''" :absent="row.account === null" />
        <span :class="{ muted: row.account === null }">{{ row.account?.name ?? t("audit.nobody") }}</span>
      </span>
    </template>
    <template #cell-what="{ row }">
      <span class="what">
        <span v-if="AUDIT_FAILURES.has(row.action)" class="ui-dot ui-dot--err" aria-hidden="true" />
        <span v-if="AUDIT_FAILURES.has(row.action)" class="visually-hidden">{{ t("audit.refused") }}</span>
        {{ text(row) }}
      </span>
    </template>
    <template #cell-from="{ row }">
      <span class="mono small">{{ row.ipAddress ?? t("audit.unknownAddress") }}</span>
    </template>
  </UiTable>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 28px 0 12px;
}

.day {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-weight: 400;
}

.day__count {
  margin-left: auto;
}

.who,
.what {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
