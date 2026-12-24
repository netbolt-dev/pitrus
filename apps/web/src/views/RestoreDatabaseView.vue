<script setup lang="ts">
// Restoring a protected database to a minute (docs/adr/0033, section 3.3 of the architecture): the minute chosen at
// the left, in local time and stored in UTC, among the ranges of the restore window, which the right column lists with
// their gaps and what the restore creates; a confirmation that shows the minute both ways. No minute is proposed: the
// latest one is often after the mistake. Then one unlock of the keys, without a passkey when this browser remembers
// them (docs/adr/0054), plans the restore, opens the keys of its backups in this browser with the master key and hands
// them over, and the procedure's page starts the restore and follows it. Before the first minute, the page says what
// it waits for, and reads the state again by itself. The restored database goes next to the original, which is not touched. On a
// phone, the same choice with a strip of days and wheels, the confirmation in a sheet; a restore that needs the main
// password (manual mode) or the master key (not kept) is done on a computer (docs/adr/0053).
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import { useRoute, useRouter } from "vue-router";

import {
  api,
  type DatabaseSummary,
  type ErrorCode,
  type Monitoring,
  type PlatformAccessMode,
  type WatchedDatabase,
} from "../api.js";
import DatabasePlace from "../components/DatabasePlace.vue";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { MasterKeyInputApi } from "../components/exposed.js";
import MasterKeyInput from "../components/MasterKeyInput.vue";
import { useTexts } from "../i18n/index.js";
import {
  type FieldApi,
  formatDuration,
  type RangeItem,
  type TimeShortcut,
  UiBanner,
  UiButton,
  UiDateTimePicker,
  UiDialog,
  UiDisclosure,
  UiEmptyState,
  UiPageHeader,
  UiProperties,
  UiProperty,
  UiRangeList,
  UiSecretField,
  UiSheet,
  UiSkeleton,
  UiTextField,
  useNarrow,
} from "../kit/index.js";
import { restoreDatabase } from "../keys/flows.js";
import { remembersKeys } from "../keys/handover.js";
import { errorCode } from "../passkeys.js";
import { startOnArrival } from "../procedures/planned.js";
import { firstMinuteAfter, gapsOf, inWindow, iso, minuteRanges } from "../restore-window.js";
import { useTrail } from "../trail.js";

const { t, locale } = useTexts();
const route = useRoute();
const router = useRouter();
const narrow = useNarrow();
const id = computed(() => String(route.params.id));
const database = ref<DatabaseSummary>();
useTrail(
  () =>
    database.value === undefined
      ? []
      : [{ label: database.value.name, to: { name: "databases" } }, { label: t("databases.restore") }],
  () =>
    database.value === undefined ? t("databases.restore") : t("restoreDatabase.title", { name: database.value.name }),
);
const watched = ref<WatchedDatabase>();
const silent = ref(false);
const mode = ref<PlatformAccessMode>();
const platformKeyHeld = ref(false);
const masterKept = ref(true);
/** Whether this browser opens the keys without a passkey: the confirmation then announces none. */
const remembered = ref(false);
const loaded = ref(false);
const error = ref<ErrorCode>();
const busy = ref(false);
const confirming = ref(false);
/**
 * Whether the confirmation is a sheet, set as it opens: made again as the other when a phone turns, it would come in
 * front of the passphrase asked for over it.
 */
const inSheet = ref(false);
const target = ref<string>();
const image = ref("");
const masterKey = useTemplateRef<MasterKeyInputApi>("masterKey");
const mainPassword = useTemplateRef<FieldApi>("mainPassword");

const MINUTE = 60_000;
/** How often the page looks again while there is nothing to restore yet. */
const READ_EVERY = 15_000;
const DAY = 24 * 60 * MINUTE;
const ranges = computed(() => minuteRanges(watched.value?.window ?? []));
const gaps = computed(() => gapsOf(ranges.value));
const pickerRanges = computed(() => ranges.value.map((range) => ({ start: iso(range.start), end: iso(range.end) })));
/** What the restore creates, on the database's server: the platform's own one is unnamed. */
const createdText = computed(() => {
  const chosen = database.value;
  if (chosen === undefined) return "";
  return chosen.serverName === ""
    ? t("restoreDatabase.createdTextOwn", { name: chosen.name })
    : t("restoreDatabase.createdText", { server: chosen.serverName, name: chosen.name });
});
/** The minute chosen, once it lies in a range: a minute in a gap is refused here, as the server does. */
const inGap = computed(() => target.value !== undefined && !inWindow(ranges.value, target.value));
const protecting = computed(() => database.value?.state === "activating");
/** With a disposable key, the person hands one over in the settings first: the restore cannot ask for it here. */
const keyMissing = computed(() => mode.value === "disposable" && !platformKeyHeld.value);
/** What a phone cannot do: type the main password, or give the master key (docs/adr/0053). */
const computerOnly = computed(() => narrow.value && (mode.value === "manual" || !masterKept.value));

/** Why nothing came in since the end of the window: its agent is silent. */
const missing = computed(() =>
  silent.value && database.value !== undefined
    ? database.value.serverName === ""
      ? t("restoreDatabase.silentReasonOwn")
      : t("restoreDatabase.silentReason", { server: database.value.serverName })
    : undefined,
);
/** Whether the window reaches now: its last minute is the latest the agent sent, a few minutes ago at most. */
const toNow = computed(() => {
  const last = ranges.value.at(-1);
  return last !== undefined && !silent.value && Date.now() - last.end < 10 * MINUTE;
});

const relative = computed(() => new Intl.RelativeTimeFormat(locale.value, { numeric: "always", style: "short" }));
const shortcuts = computed<TimeShortcut[]>(() => [
  { label: relative.value.format(-5, "minute"), ago: 5 * MINUTE },
  { label: relative.value.format(-15, "minute"), ago: 15 * MINUTE },
  { label: relative.value.format(-1, "hour"), ago: 60 * MINUTE },
  { label: t("restoreDatabase.yesterday"), ago: DAY },
]);

/** A minute in the time of this device, in full; and the same in UTC. */
const long = (at: string | number) =>
  new Intl.DateTimeFormat(locale.value, { dateStyle: "full", timeStyle: "short", hourCycle: "h23" }).format(
    new Date(at),
  );
const utc = (at: string) =>
  new Intl.DateTimeFormat(locale.value, {
    timeZone: "UTC",
    dateStyle: "full",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(new Date(at));
const dayOf = (at: number) =>
  new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short" }).format(new Date(at));
const clockOf = (at: number) =>
  new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** The window in a sentence: since when, until when, and its gaps. */
const since = computed(() => {
  const first = ranges.value[0];
  return first === undefined
    ? ""
    : t("restoreDatabase.windowSince", { day: dayOf(first.start), time: clockOf(first.start) });
});
const summary = computed(() => {
  const last = ranges.value.at(-1);
  if (last === undefined) return "";
  const open = silent.value ? Date.now() - last.end : 0;
  const holes = [...gaps.value.map((gap) => gap.end - gap.start), ...(open > MINUTE ? [open] : [])];
  const except =
    holes.length === 0
      ? ""
      : holes.length === 1
        ? t("restoreDatabase.windowOneGap", { duration: formatDuration(holes[0] ?? 0, locale.value) })
        : t("restoreDatabase.windowGaps", { count: holes.length });
  return toNow.value
    ? t("restoreDatabase.windowToNow", { except })
    : t("restoreDatabase.windowUntil", { time: `${dayOf(last.end)} ${clockOf(last.end)}`, except });
});
const span = (start: number, end: number, now = false) =>
  `${dayOf(start)} ${clockOf(start)} → ${now ? t("restoreDatabase.now") : sameDay(start, end) ? clockOf(end) : `${dayOf(end)} ${clockOf(end)}`}`;
const rangeItems = computed<RangeItem[]>(() => {
  const items: RangeItem[] = [];
  ranges.value.forEach((range, index) => {
    const gap = index > 0 ? gaps.value.find((candidate) => candidate.end === range.start) : undefined;
    if (gap !== undefined) {
      items.push({
        key: `gap-${String(gap.start)}`,
        text: span(gap.start, gap.end),
        duration: formatDuration(gap.end - gap.start, locale.value),
        tone: "gap",
        note: t("restoreDatabase.gapNote"),
      });
    }
    const last = index === ranges.value.length - 1;
    const end = last && toNow.value ? Date.now() : range.end;
    items.push({
      key: String(range.start),
      text: span(range.start, range.end, last && toNow.value),
      duration: formatDuration(end - range.start, locale.value),
      tone: "ok",
    });
  });
  const last = ranges.value.at(-1);
  if (last !== undefined && missing.value !== undefined) {
    items.push({
      key: "silent",
      text: span(last.end, Date.now(), true),
      duration: formatDuration(Date.now() - last.end, locale.value),
      tone: "gap",
      note: t("restoreDatabase.silentNote", { reason: missing.value }),
    });
  }
  return items;
});

/** What the page waits for while no minute can be restored: the first copy, or the log that follows it. */
const emptyTitle = computed(() =>
  watched.value?.latestFullBackup == null ? t("restoreDatabase.emptyTitle") : t("restoreDatabase.copiedTitle"),
);
const emptyText = computed(() => {
  const name = database.value?.name ?? "";
  const copied = watched.value?.latestFullBackup;
  if (copied == null) return t("restoreDatabase.emptyText", { name });
  const ready = firstMinuteAfter(copied);
  const done = clockOf(Date.parse(copied));
  return ready > Date.now()
    ? t("restoreDatabase.copiedText", { time: done, ready: clockOf(ready) })
    : t("restoreDatabase.copiedSoon", { time: done });
});

/** Reads what the last round of the monitoring says of this database and of its agent. */
function read(monitoring: Monitoring): void {
  const agent = monitoring.agents.find((candidate) =>
    candidate.databases.some((watchedDatabase) => watchedDatabase.database === id.value),
  );
  watched.value = agent?.databases.find((candidate) => candidate.database === id.value);
  silent.value = agent?.silent === true;
}

/** While there is nothing to restore yet, reads the state again: the server reads the storage every minute. */
async function readAgain(): Promise<void> {
  if (!loaded.value || database.value === undefined || (ranges.value.length > 0 && !protecting.value)) return;
  const [registry, monitoring] = await Promise.all([
    api.databases().catch(() => undefined),
    api.monitoring().catch(() => undefined),
  ]);
  database.value = registry?.databases.find((candidate) => candidate.id === id.value) ?? database.value;
  if (monitoring !== undefined) read(monitoring);
}

async function load(): Promise<void> {
  loaded.value = false;
  error.value = undefined;
  try {
    const [registry, monitoring, settings, keys] = await Promise.all([
      api.databases(),
      // The repository read now, for the latest window: the last round may be a few minutes old.
      api.checkNow().catch(() => api.monitoring()),
      api.settings(),
      api.keys(),
    ]);
    database.value = registry.databases.find((candidate) => candidate.id === id.value);
    read(monitoring);
    remembered.value = await remembersKeys();
    mode.value = settings.platformAccess?.mode;
    masterKept.value = keys.masterKey?.kept === true;
    if (mode.value === "disposable") {
      platformKeyHeld.value = (await api.platformKeyStatus()).held;
    }
    if (database.value === undefined) {
      error.value = "database_not_found";
    }
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    loaded.value = true;
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  timer = setInterval(() => void readAgain(), READ_EVERY);
  await load();
});
onUnmounted(() => {
  clearInterval(timer);
});

function askConfirmation(): void {
  if (target.value === undefined || inGap.value) {
    return;
  }
  error.value = undefined;
  inSheet.value = narrow.value;
  confirming.value = true;
}

async function restore(): Promise<void> {
  const shown = database.value;
  const minute = target.value;
  if (shown === undefined || minute === undefined) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    const masterKeyText = masterKept.value ? undefined : await masterKey.value?.read();
    const password = mode.value === "manual" ? mainPassword.value?.read() : undefined;
    if (mode.value === "manual" && (password === undefined || password === "")) {
      throw new Error("main_password_needed");
    }
    const procedureId = await restoreDatabase({
      databaseId: shown.id,
      target: minute,
      image: image.value.trim() === "" ? null : image.value.trim(),
      ...(masterKeyText === undefined ? {} : { masterKeyText }),
      ...(password === undefined ? {} : { mainPassword: password }),
      sealedPlatformKey: mode.value === "sealed",
    });
    startOnArrival(procedureId);
    masterKey.value?.clear();
    mainPassword.value?.clear();
    confirming.value = false;
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    error.value =
      failure instanceof Error && failure.message === "main_password_needed"
        ? "main_password_needed"
        : errorCode(failure);
    // Without the passphrase, the confirmation stays open, to try again or give up.
    confirming.value &&= error.value === "unlock_cancelled";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSkeleton v-if="!loaded" :lines="5" />
  <ErrorMessage v-else-if="database === undefined" :code="error" />
  <template v-else>
    <UiPageHeader
      class="page-head"
      :title="t('restoreDatabase.title', { name: database.name })"
      :subtitle="narrow ? undefined : t('restoreDatabase.introNext', { name: database.name })"
    >
      <template #meta><DatabasePlace :place="database.place" :host="database.host" /></template>
    </UiPageHeader>

    <UiEmptyState
      v-if="protecting"
      icon="database"
      framed
      :title="t('restoreDatabase.protectingTitle', { name: database.name })"
      :text="t('restoreDatabase.protectingText')"
    >
      <UiButton v-if="database.procedureId" :to="{ name: 'procedure', params: { id: database.procedureId } }">
        {{ t("databases.seeProcedure") }}
      </UiButton>
    </UiEmptyState>
    <UiEmptyState
      v-else-if="watched === undefined"
      icon="database"
      framed
      :title="t('restoreDatabase.unknownTitle')"
      :text="t('restoreDatabase.windowUnknown')"
    >
      <UiButton icon="restore" @click="load">{{ t("restoreDatabase.retry") }}</UiButton>
    </UiEmptyState>
    <UiEmptyState
      v-else-if="ranges.length === 0"
      icon="clock"
      framed
      :title="emptyTitle"
      :text="emptyText"
      data-testid="restore-waiting"
    >
      <UiButton :to="{ name: 'databases' }">{{ t("restoreDatabase.back") }}</UiButton>
    </UiEmptyState>
    <UiEmptyState
      v-else-if="computerOnly"
      icon="info"
      framed
      :title="t('restoreDatabase.computerTitle')"
      :text="mode === 'manual' ? t('restoreDatabase.computerManual') : t('restoreDatabase.computerMasterKey')"
    >
      <UiButton :to="{ name: 'databases' }">{{ t("restoreDatabase.back") }}</UiButton>
    </UiEmptyState>

    <div v-else class="restore">
      <form class="restore__form stack" data-testid="restore-form" @submit.prevent="askConfirmation">
        <UiDateTimePicker
          v-model="target"
          :label="t('restoreDatabase.target')"
          :day-label="t('restoreDatabase.day')"
          :time-label="t('restoreDatabase.time')"
          :ranges="pickerRanges"
          :missing="missing"
          :shortcuts="shortcuts"
          :prompt="t('restoreDatabase.chooseMinute')"
        >
          <template #bar>
            <UiButton
              type="submit"
              variant="primary"
              icon="restore"
              :disabled="target === undefined || inGap || keyMissing"
              data-testid="restore-submit"
            >
              {{ t("restoreDatabase.submit") }}
            </UiButton>
          </template>
        </UiDateTimePicker>

        <UiSecretField
          v-if="mode === 'manual'"
          ref="mainPassword"
          :label="t('manual.mainPassword')"
          :hint="t('restoreDatabase.mainPasswordFor', { name: database.name })"
          mono
          data-testid="restore-main-password"
        />
        <section v-if="!masterKept" class="restore__card stack-sm">
          <h2 class="restore__card-title">{{ t("restoreDatabase.masterKeyTitle") }}</h2>
          <p class="subtle small">{{ t("restoreDatabase.masterKeyHint") }}</p>
          <MasterKeyInput ref="masterKey" name="restore-master-key" />
        </section>
        <UiDisclosure v-if="!narrow" :label="t('restoreDatabase.options')">
          <div class="restore__card">
            <UiTextField
              v-model="image"
              :label="t('restoreDatabase.image')"
              :hint="t('restoreDatabase.imageHint')"
              mono
              data-testid="restore-image"
            />
          </div>
        </UiDisclosure>

        <UiBanner v-if="keyMissing" tone="warn">
          {{ t("errors.platform_key_needed") }}
          <template #action>
            <UiButton variant="ghost" size="sm" :to="{ name: 'settings' }">{{ t("databases.toSettings") }}</UiButton>
          </template>
        </UiBanner>
        <ErrorMessage v-if="!confirming" :code="error" />
        <div v-if="!narrow" class="actions">
          <UiButton
            type="submit"
            variant="primary"
            icon="restore"
            :disabled="target === undefined || inGap || keyMissing"
            data-testid="restore-submit"
          >
            {{ t("restoreDatabase.submit") }}
          </UiButton>
          <UiButton variant="ghost" :to="{ name: 'databases' }">{{ t("kit.cancel") }}</UiButton>
        </div>
      </form>

      <aside v-if="!narrow" class="restore__card restore__window" data-testid="restore-window">
        <p class="restore__eyebrow">{{ t("restoreDatabase.windowTitle") }}</p>
        <p class="restore__since">{{ since }}</p>
        <p class="restore__summary">{{ summary }}</p>
        <UiRangeList :label="t('restoreDatabase.windowTitle')" :items="rangeItems" />
        <div class="restore__created">
          <p class="restore__eyebrow">{{ t("restoreDatabase.createdTitle") }}</p>
          <p class="small">
            {{ createdText }}
          </p>
        </div>
      </aside>
    </div>

    <UiSheet
      v-if="inSheet"
      v-model:open="confirming"
      :title="t('restoreDatabase.confirmTitle', { name: database.name })"
      :description="remembered ? t('restoreDatabase.confirmIntro') : t('restoreDatabase.confirmPasskey')"
    >
      <UiProperties v-if="target !== undefined">
        <UiProperty :label="t('databases.place')">
          <DatabasePlace :place="database.place" :host="database.host" />
        </UiProperty>
        <UiProperty :label="t('restoreDatabase.confirmLocal')">
          <strong data-testid="restore-confirm-local">{{ long(target) }}</strong>
        </UiProperty>
        <UiProperty :label="t('restoreDatabase.confirmUtc')">
          <span class="mono" data-testid="restore-confirm-utc">{{ utc(target) }}</span>
        </UiProperty>
      </UiProperties>
      <ErrorMessage :code="error" />
      <template #actions>
        <UiButton variant="primary" icon="restore" :loading="busy" data-testid="restore-confirm" @click="restore">
          {{ t("restoreDatabase.confirm") }}
        </UiButton>
        <UiButton variant="ghost" :disabled="busy" @click="confirming = false">{{ t("kit.cancel") }}</UiButton>
      </template>
    </UiSheet>
    <UiDialog
      v-else
      v-model:open="confirming"
      :title="t('restoreDatabase.confirmTitle', { name: database.name })"
      :description="t('restoreDatabase.confirmIntro')"
    >
      <UiProperties v-if="target !== undefined">
        <UiProperty :label="t('databases.place')">
          <DatabasePlace :place="database.place" :host="database.host" />
        </UiProperty>
        <UiProperty :label="t('restoreDatabase.confirmLocal')">
          <strong data-testid="restore-confirm-local">{{ long(target) }}</strong>
        </UiProperty>
        <UiProperty :label="t('restoreDatabase.confirmUtc')">
          <span class="mono" data-testid="restore-confirm-utc">{{ utc(target) }}</span>
        </UiProperty>
      </UiProperties>
      <ErrorMessage :code="error" />
      <template #actions>
        <UiButton variant="ghost" :disabled="busy" @click="confirming = false">{{ t("kit.cancel") }}</UiButton>
        <UiButton variant="primary" :loading="busy" data-testid="restore-confirm" @click="restore">
          {{ t("restoreDatabase.confirm") }}
        </UiButton>
      </template>
    </UiDialog>
  </template>
</template>

<style scoped>
.restore {
  display: grid;
  grid-template-columns: minmax(0, 740px) minmax(260px, 340px);
  gap: 32px;
  align-items: start;
}

.restore__form {
  gap: 24px;
}

.restore__card {
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}

.restore__card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.restore__window {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.restore__eyebrow {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}

.restore__since {
  margin: 8px 0 0;
  font-size: 15px;
  font-weight: 600;
}

.restore__summary {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--muted);
}

.restore__created {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.restore__created .small {
  margin: 0;
  line-height: 1.6;
}

@media (width <= 1100px) {
  .restore {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (width > 760px) {
  .page-head {
    margin-bottom: 28px;
  }
}
</style>
