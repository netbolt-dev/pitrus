<script setup lang="ts">
// The databases (docs/adr/0027): those Pitrus protects, or protected, with the server of their agent; those restored
// next to them; then those of the platform not protected yet, with the server each runs on, which can be protected. A
// database deactivated stays listed, abandoned, while its backups are kept, and can still be restored (section 3.4).
// Deactivating is not destructive: a dialog says what it does, and asks whether the settings go too. Each restored
// database shows the date until which Pitrus proposes to keep it, which the person can move, flagged once past
// (section 3.5), and its discard behind a typed confirmation (docs/adr/0033): nothing is deleted at that date. A
// restored database is switched over to from its row (docs/adr/0037): copying it back starts with a check that
// changes nothing; repointing asks first whether the original is stopped. A repoint leaves the copy as the working
// database, which is discarded like any restored one, the agent letting it go first. A release of the platform this
// version of Pitrus was not verified against is said at the top, with the guide of the releases it supports:
// nothing is refused, but a procedure may fail midway (architecture, section 7). Each database shows its place on the
// platform, which tells it from another of the same name (docs/adr/0055): the lists are read again once the platform
// gave a place Pitrus did not know, and the host name stands in for one still unknown. On a phone, the same lists as rows
// to touch, each opening its detail in a sheet; protecting, copying back, repointing and discarding are done on a
// computer (docs/adr/0053).
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import {
  api,
  type DatabaseSummary,
  type ErrorCode,
  type PlatformAccessMode,
  type PlatformDatabase,
  type PlatformRelease,
  type RestoredDatabase,
  type Retention,
  type WatchedDatabase,
} from "../api.js";
import DatabasePlace from "../components/DatabasePlace.vue";
import DatabaseRetentionDialog from "../components/DatabaseRetentionDialog.vue";
import ErrorMessage from "../components/ErrorMessage.vue";
import RenameDialog from "../components/RenameDialog.vue";
import { daysText, erasedText } from "../components/retention.js";
import RepointDialog from "../components/RepointDialog.vue";
import { useTexts } from "../i18n/index.js";
import {
  formatDuration,
  type MenuAction,
  type TableColumn,
  type TapItem,
  UiBanner,
  UiButton,
  UiCheckbox,
  UiConfirmDialog,
  UiCopyValue,
  UiDialog,
  UiEmptyState,
  UiIcon,
  UiMenu,
  UiPageHeader,
  UiProperties,
  UiProperty,
  UiRelativeTime,
  UiSection,
  UiSheet,
  UiSkeleton,
  UiStatus,
  UiTable,
  UiTapList,
  UiText,
  useNarrow,
} from "../kit/index.js";
import { handOverSealedPlatformKey } from "../keys/flows.js";
import { withKeys } from "../keys/handover.js";
import { confirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { placeText, tellApart } from "../place.js";
import { startOnArrival } from "../procedures/planned.js";
import { minuteRanges, gapsOf } from "../restore-window.js";
import { releasesGuide } from "../site.js";

const { t, locale, server } = useTexts();
const router = useRouter();
const narrow = useNarrow();
const databases = ref<DatabaseSummary[]>([]);
const platform = ref<PlatformDatabase[]>([]);
const release = ref<PlatformRelease>();
const platformName = ref("");
const mode = ref<PlatformAccessMode>();
const loaded = ref(false);
const platformLoaded = ref(false);
const error = ref<ErrorCode>();
const platformError = ref<ErrorCode>();
/** Why the platform's key could not be opened here. */
const keyError = ref<ErrorCode>();
/** The database whose rename dialog is open. */
const renaming = ref<DatabaseSummary>();
/** The kept duration of each database; undefined until read, which the lists do without. */
const retention = ref<Retention>();
/** The database whose kept duration is open in its dialog. */
const keeping = ref<DatabaseSummary>();
/** The database whose deactivation dialog is open. */
const deactivating = ref<DatabaseSummary>();
const removeSettings = ref(false);
const busy = ref(false);
const dialogError = ref<ErrorCode>();
const deactivatingName = computed(() => deactivating.value?.name ?? "");
const restored = ref<RestoredDatabase[]>([]);
/** The restored database whose discard dialog is open. */
const discarding = ref<RestoredDatabase>();
const discardOpen = computed({
  get: () => discarding.value !== undefined,
  set: (open: boolean) => {
    if (!open) discarding.value = undefined;
  },
});
const restoredError = ref<ErrorCode>();
const discardingName = computed(() => discarding.value?.name ?? "");
/** What the monitoring read of each database, for its detail on a phone. */
const watched = ref(new Map<string, WatchedDatabase>());
/** The database, or the restored one, whose sheet is open on a phone. */
const opened = ref<DatabaseSummary>();
const openedCopy = ref<RestoredDatabase>();

const RESTORED_STATES = {
  restoring: ["databases.stateRestoring", "info"],
  restored: ["databases.stateRestored", "info"],
  repointing: ["databases.stateRepointing", "info"],
  working: ["databases.stateWorking", "ok"],
  discarding: ["databases.stateDiscarding", "info"],
  discarded: ["databases.stateDiscarded", "none"],
} as const;

const STATES = {
  activating: ["databases.stateActivating", "info"],
  protected: ["databases.stateProtected", "ok"],
  deactivating: ["databases.stateDeactivating", "info"],
  abandoned: ["databases.stateAbandoned", "none"],
} as const;

/** The restored database whose repoint dialog is open. */
const repointing = ref<RestoredDatabase>();

/** The switchovers of a restored database, from its row: a copy back starts with its check. */
function switchovers(copy: RestoredDatabase): MenuAction[] {
  return [
    { label: t("switchover.copyBack"), select: () => void checkCopyBack(copy) },
    {
      label: t("switchover.repoint"),
      confirms: true,
      select: () => {
        repointing.value = copy;
      },
    },
  ];
}

/** The other gestures of a protected database: its agent, and its deactivation. */
function databaseActions(database: DatabaseSummary): MenuAction[] {
  const actions: MenuAction[] = [
    { label: t("databases.seeAgent"), icon: "agent", select: () => void router.push({ name: "agents" }) },
  ];
  // Renamed on the platform, which manual mode does not reach, nor for a database Pitrus restored (docs/adr/0056).
  if (database.state === "protected" && database.renamable && mode.value !== undefined && mode.value !== "manual") {
    actions.push({
      label: t("databases.rename"),
      confirms: true,
      select: () => {
        renaming.value = database;
      },
    });
  }
  // Also of a database deactivated: its backups stay, for as long as their duration says (docs/adr/0063).
  if (keptApart(database)) {
    actions.push({
      label: t("databases.changeKept"),
      confirms: true,
      select: () => {
        keeping.value = database;
      },
    });
  }
  if (database.state === "protected") {
    actions.push({
      label: t("databases.deactivate"),
      confirms: true,
      danger: true,
      select: () => {
        openDeactivation(database);
      },
    });
  }
  return actions;
}

/** The other gestures of a restored database: its restore, more days, and its discard. */
function restoredActions(copy: RestoredDatabase): MenuAction[] {
  const actions: MenuAction[] = [
    {
      label: t("databases.seeRestore"),
      select: () => void router.push({ name: "procedure", params: { id: copy.id } }),
    },
  ];
  if (copy.state === "restored") {
    actions.push({ label: t("databases.keepLonger"), select: () => void keepLonger(copy) });
  }
  if (copy.state === "restored" || copy.state === "working") {
    actions.push({
      label: t("databases.discard"),
      confirms: true,
      danger: true,
      select: () => {
        openDiscard(copy);
      },
    });
  }
  return actions;
}

/** Plans the check of a copy back, which changes nothing, and follows it. */
async function checkCopyBack(copy: RestoredDatabase): Promise<void> {
  restoredError.value = undefined;
  try {
    const { procedureId } = await withKeys(() => api.checkCopyBack(copy.id));
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    restoredError.value = errorCode(failure);
  }
}

/** Follows the repoint planned: its page shows the warnings before the name is typed. */
async function followRepoint(procedureId: string): Promise<void> {
  await router.push({ name: "procedure", params: { id: procedureId } });
}

const columns = computed<TableColumn[]>(() => [
  { key: "name", label: t("databases.name") },
  { key: "server", label: t("databases.server") },
  { key: "place", label: t("databases.place") },
  { key: "state", label: t("databases.state") },
  { key: "kept", label: t("settings.keepDays") },
  { key: "since", label: t("databases.protectedSince") },
  { key: "action", label: t("databases.actions"), hideLabel: true, align: "end" },
]);

const restoredColumns = computed<TableColumn[]>(() => [
  { key: "name", label: t("databases.restoredName") },
  { key: "state", label: t("databases.state") },
  { key: "keep", label: t("databases.keepUntil") },
  { key: "action", label: t("databases.actions"), hideLabel: true, align: "end" },
]);

const platformColumns = computed<TableColumn[]>(() => [
  { key: "name", label: t("databases.name") },
  { key: "image", label: t("databases.image") },
  { key: "server", label: t("databases.server") },
  { key: "place", label: t("databases.place") },
  { key: "action", label: t("databases.actions"), hideLabel: true, align: "end" },
]);

/** How long a database is kept, and after how long what it deleted has left its backups, as the bucket stands. */
function keptOf(database: DatabaseSummary): { kept: string; erased: string | undefined } | undefined {
  const entry = retention.value?.databases.find((known) => known.database === database.id);
  if (entry === undefined) return undefined;
  return entry.keepDays === null
    ? { kept: t("databases.keptAll"), erased: undefined }
    : { kept: daysText(entry.keepDays, t), erased: erasedText(entry.erasedAfterDays, t) };
}
/** Whether a database may be kept for less than the others, or is already: not for less than a day. */
function keptApart(database: DatabaseSummary): boolean {
  const read = retention.value;
  const entry = read?.databases.find((known) => known.database === database.id);
  if (read === undefined || entry === undefined || read.mode === "keep_everything") return false;
  return entry.ownKeepDays !== null || (read.keepDays ?? 0) > 1;
}
const openedKept = computed(() => (opened.value === undefined ? undefined : keptOf(opened.value)));

/** What tells each protected database from the others: its place, or its host name until Pitrus read the place. */
const apart = computed(() => tellApart(databases.value));
const placeOf = (database: DatabaseSummary) => apart.value.get(database.id)?.place ?? placeText(database);
const labelOf = (database: DatabaseSummary) => apart.value.get(database.id)?.label ?? database.name;
/** Whether a protected database still has no place known: its host name stands in for it, which the list says. */
const placeMissing = computed(() => databases.value.some((database) => database.place.length === 0));

/** The restored databases still on the platform, or under way: those discarded are not listed. */
const shownRestored = computed(() => restored.value.filter((copy) => copy.state !== "discarded"));
/** The databases of the platform Pitrus does not protect yet. */
/**
 * The databases of the platform left to protect. A restored database is one of them too: the person may protect it to
 * keep it for good (docs/guides/restore.md).
 */
const unprotected = computed(() => platform.value.filter((database) => database.protection === null));
const hasPlatformKey = computed(
  () => platformError.value !== "platform_key_needed" && platformError.value !== "platform_access_missing",
);

/** The platform's key is sealed, and only waits for the passkey that opens it. */
const keySealed = computed(() => mode.value === "sealed" && platformError.value === "platform_key_needed");

const countOf = (count: number) => (count === 1 ? t("databases.countOne") : t("databases.count", { count }));
const unprotectedCount = computed(() =>
  unprotected.value.length === 1
    ? t("databases.unprotectedOne")
    : t("databases.unprotected", { count: unprotected.value.length }),
);

/** Whether the date until which Pitrus proposed to keep a restored database is past: it is still there. */
function keptPast(copy: RestoredDatabase): boolean {
  return copy.keepUntil !== null && new Date(copy.keepUntil).getTime() < Date.now();
}

const shortDay = (iso: string) =>
  new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short" }).format(new Date(iso));
const dayAndClock = (iso: string) =>
  new Intl.DateTimeFormat(locale.value, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
const weekdayAndClock = (iso: string) =>
  new Intl.DateTimeFormat(locale.value, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
const weekdayDay = (iso: string) =>
  new Intl.DateTimeFormat(locale.value, { weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
const utcClock = (iso: string) =>
  new Intl.DateTimeFormat(locale.value, { timeZone: "UTC", timeStyle: "short", hourCycle: "h23" }).format(
    new Date(iso),
  );
const engineOf = (database: { engineName: string; version: string }) =>
  t("databases.engineVersion", { engine: database.engineName, version: database.version });
const serverOfCopy = (copy: RestoredDatabase) =>
  server(databases.value.find((database) => database.id === copy.databaseId)?.serverName ?? null);

async function load(): Promise<void> {
  try {
    const [registry, copies, settings] = await Promise.all([
      api.databases(),
      api.restored(),
      api.settings(),
      loadRetention(),
    ]);
    databases.value = registry.databases;
    restored.value = copies.restored;
    platformName.value = settings.platform;
    mode.value = settings.platformAccess?.mode;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    loaded.value = true;
  }
  await loadPlatform();
  if (narrow.value) await loadWatched();
}

/** The kept durations, which the list only adds to what it shows: without them, it shows the rest. */
async function loadRetention(): Promise<void> {
  retention.value = await api.retention().catch(() => retention.value);
}

/** The databases of the platform, read with its key: this browser hands it over alone when it remembers the keys. */
async function loadPlatform(): Promise<void> {
  try {
    const listing = await withKeys(api.platformDatabases);
    platform.value = listing.databases;
    release.value = listing.release;
    platformError.value = undefined;
    await followLabels(listing.databases);
  } catch (failure) {
    platformError.value = errorCode(failure);
  } finally {
    platformLoaded.value = true;
  }
}

/** Reads the lists again when the platform, just read, shows a protected database by a name or at a place they do not. */
async function followLabels(listed: readonly PlatformDatabase[]): Promise<void> {
  const known = new Map(databases.value.map((database) => [database.id, database]));
  const changed = listed.some(({ protection, name, place }) => {
    const shown = protection === null ? undefined : known.get(protection.id);
    return shown !== undefined && (shown.name !== name || (place.length > 0 && placeText(shown) !== place.join(" / ")));
  });
  if (!changed && !placeMissing.value) return;
  try {
    await readRegistry();
  } catch {
    // The lists keep what they show: the next visit reads the names and the places.
  }
}

/** The protected and the restored databases, as Pitrus now shows them. */
async function readRegistry(): Promise<void> {
  const [registry, copies] = await Promise.all([api.databases(), api.restored()]);
  databases.value = registry.databases;
  restored.value = copies.restored;
}

/** After a rename: the lists again, then the platform's, whose key the rename may just have handed over. */
async function readAfterRename(): Promise<void> {
  try {
    await readRegistry();
  } catch (failure) {
    error.value = errorCode(failure);
  }
  await loadPlatform();
}

/** Opens the sealed key of the platform with the passkey, here rather than in the settings, then reads the list. */
async function openPlatformKey(): Promise<void> {
  busy.value = true;
  keyError.value = undefined;
  try {
    await handOverSealedPlatformKey();
    await loadPlatform();
  } catch (failure) {
    keyError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

/** What the monitoring read, for the details of a phone: read once the screen is narrow. */
async function loadWatched(): Promise<void> {
  try {
    const monitoring = await api.monitoring();
    watched.value = new Map(
      monitoring.agents.flatMap((agent) => agent.databases).map((database) => [database.database, database]),
    );
  } catch {
    // The detail of a database shows what it knows without the monitoring.
  }
}

onMounted(load);
watch(narrow, (now) => {
  if (now && watched.value.size === 0) void loadWatched();
});

function openDeactivation(database: DatabaseSummary): void {
  dialogError.value = undefined;
  removeSettings.value = false;
  deactivating.value = database;
}

async function keepLonger(copy: RestoredDatabase): Promise<void> {
  restoredError.value = undefined;
  try {
    const { keepUntil } = await api.keepRestored(copy.id);
    restored.value = restored.value.map((item) => (item.id === copy.id ? { ...item, keepUntil } : item));
    if (openedCopy.value?.id === copy.id) openedCopy.value = { ...copy, keepUntil };
  } catch (failure) {
    restoredError.value = errorCode(failure);
  }
}

function openDiscard(copy: RestoredDatabase): void {
  dialogError.value = undefined;
  discarding.value = copy;
}

async function discard(typed: string): Promise<void> {
  const copy = discarding.value;
  if (copy === undefined) {
    return;
  }
  busy.value = true;
  dialogError.value = undefined;
  try {
    const { procedureId } = await api.discard(copy.id, typed, await confirmation("discard"));
    startOnArrival(procedureId);
    discarding.value = undefined;
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    dialogError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function deactivate(): Promise<void> {
  const database = deactivating.value;
  if (database === undefined) {
    return;
  }
  busy.value = true;
  dialogError.value = undefined;
  try {
    const { procedureId } = await api.deactivate(database.id, removeSettings.value, await confirmation("deactivation"));
    startOnArrival(procedureId);
    deactivating.value = undefined;
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    dialogError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

// --- On a phone ---------------------------------------------------------------------------------------------------

const protectedItems = computed<TapItem[]>(() =>
  databases.value.map((database) => ({
    key: database.id,
    title: database.name,
    detail: `${placeOf(database)} · ${server(database.serverName)}`,
    status: { tone: STATES[database.state][1], label: t(STATES[database.state][0]) },
  })),
);
const restoredItems = computed<TapItem[]>(() =>
  shownRestored.value.map((copy) => ({
    key: copy.id,
    title: t("databases.restoredFrom", { name: copy.databaseName }),
    detail: `${placeText({ place: copy.databasePlace, host: copy.databaseHost })} · ${
      copy.keepUntil === null
        ? dayAndClock(copy.target)
        : t("databases.targetKept", { time: dayAndClock(copy.target), date: shortDay(copy.keepUntil) })
    }`,
    code: copy.name,
  })),
);
const phoneNote = computed(() =>
  unprotected.value.length === 1
    ? t("databases.phoneUnprotectedOne", { platform: platformName.value })
    : t("databases.phoneUnprotected", { count: unprotected.value.length, platform: platformName.value }),
);
const openedTitle = computed(() => opened.value?.name ?? "");
const openedDescription = computed(() =>
  opened.value === undefined ? undefined : `${engineOf(opened.value)} · ${server(opened.value.serverName)}`,
);
/** Why a protected database shows its host name in place of its place, and what reads the place. */
const placeNote = computed(() => {
  const why = t("databases.placeUnknown", { platform: platformName.value });
  return keySealed.value ? `${why} ${t("databases.placeUnknownKey", { platform: platformName.value })}` : why;
});
const platformTitle = computed(() =>
  mode.value === "manual"
    ? t("databases.onPlatform", { platform: platformName.value })
    : t("databases.toProtect", { platform: platformName.value }),
);
const openedSheet = computed({
  get: () => opened.value !== undefined,
  set: (open: boolean) => {
    if (!open) opened.value = undefined;
  },
});
const openedCopySheet = computed({
  get: () => openedCopy.value !== undefined,
  set: (open: boolean) => {
    if (!open) openedCopy.value = undefined;
  },
});
/** What the monitoring read of the database opened: its window, its first gap, its full backup, its uploads. */
const detail = computed(() => {
  const database = opened.value;
  const read = database === undefined ? undefined : watched.value.get(database.id);
  if (read === undefined) return undefined;
  const ranges = minuteRanges(read.window ?? []);
  const first = ranges[0];
  const last = ranges.at(-1);
  const gap = gapsOf(ranges).at(-1);
  const recent = last !== undefined && Date.now() - last.end < 10 * 60_000;
  return {
    window:
      first === undefined || last === undefined
        ? undefined
        : recent
          ? t("databases.windowToNow", { start: dayAndClock(new Date(first.start).toISOString()) })
          : t("databases.windowTo", {
              start: dayAndClock(new Date(first.start).toISOString()),
              end: dayAndClock(new Date(last.end).toISOString()),
            }),
    gap:
      gap === undefined
        ? undefined
        : t("databases.gapValue", {
            day: shortDay(new Date(gap.start).toISOString()),
            start: utcLess(gap.start),
            end: utcLess(gap.end),
          }),
    fullBackup: read.latestFullBackup,
    uploads:
      read.uploadLagSeconds === null || read.uploadLagSeconds < 120
        ? t("databases.uploadsUpToDate")
        : t("databases.uploadsLate", { duration: formatDuration(read.uploadLagSeconds * 1000, locale.value) }),
  };
});
const utcLess = (at: number) =>
  new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));

function selectDatabase(key: string): void {
  opened.value = databases.value.find((database) => database.id === key);
}

function selectCopy(key: string): void {
  openedCopy.value = restored.value.find((copy) => copy.id === key);
}
</script>

<template>
  <UiPageHeader
    class="page-head"
    :title="t('databases.title')"
    :subtitle="narrow ? undefined : t('databases.introShort')"
  >
    <template v-if="mode === 'manual' && !narrow" #actions>
      <UiButton variant="primary" icon="plus" :to="{ name: 'protect-manual' }">{{ t("databases.addManual") }}</UiButton>
    </template>
  </UiPageHeader>
  <UiBanner v-if="release && !release.supported && !narrow" data-testid="platform-release-unsupported">
    {{ t("databases.releaseShort", { platform: platformName, release: release.name }) }}
    <template #action>
      <a class="databases__guide" :href="releasesGuide(locale)" target="_blank" rel="noopener">
        {{ t("databases.releasesLink") }}<UiIcon name="chevronRight" :size="14" />
      </a>
    </template>
  </UiBanner>
  <ErrorMessage :code="error" />

  <!-- On a phone: rows to touch, each opening its detail. -->
  <template v-if="narrow">
    <UiSkeleton v-if="!loaded" :lines="3" />
    <template v-else>
      <UiTapList
        v-if="databases.length > 0"
        :title="t('databases.protectedShort')"
        :count="databases.length"
        :items="protectedItems"
        data-testid="databases"
        @select="selectDatabase"
      />
      <UiEmptyState v-else icon="shield" :title="t('databases.noneTitle')" :text="t('databases.phoneNone')" />
      <UiTapList
        v-if="shownRestored.length > 0"
        :title="t('databases.restoredShort')"
        :count="shownRestored.length"
        :items="restoredItems"
        data-testid="restored-databases"
        @select="selectCopy"
      />
      <p v-if="unprotected.length > 0" class="databases__phone-note">
        <UiIcon name="info" :size="14" />{{ phoneNote }}
      </p>
    </template>

    <UiSheet v-model:open="openedSheet" :title="openedTitle" :description="openedDescription">
      <template #aside>
        <UiStatus v-if="opened" :tone="STATES[opened.state][1]">{{ t(STATES[opened.state][0]) }}</UiStatus>
      </template>
      <UiProperties v-if="opened">
        <UiProperty :label="t('databases.place')">
          <DatabasePlace :place="opened.place" :host="opened.host" />
        </UiProperty>
        <UiProperty v-if="openedKept" :label="t('settings.keepDays')">
          {{ openedKept.kept }}<template v-if="openedKept.erased">, {{ openedKept.erased }}</template>
        </UiProperty>
        <template v-if="detail">
          <UiProperty v-if="detail.window" :label="t('databases.windowLabel')">{{ detail.window }}</UiProperty>
          <UiProperty v-if="detail.gap" :label="t('databases.gapLabel')">
            <span class="databases__warn">{{ detail.gap }}</span>
          </UiProperty>
          <UiProperty v-if="detail.fullBackup" :label="t('databases.fullBackupLabel')">
            <UiRelativeTime :time="detail.fullBackup" />
          </UiProperty>
          <UiProperty :label="t('databases.uploadsLabel')">{{ detail.uploads }}</UiProperty>
        </template>
      </UiProperties>
      <template #actions>
        <UiButton
          v-if="opened && (opened.state === 'protected' || opened.state === 'abandoned')"
          variant="primary"
          icon="restore"
          :to="{ name: 'restore-database', params: { id: opened.id } }"
        >
          {{ t("databases.restore") }}
        </UiButton>
        <UiButton
          v-else-if="opened?.procedureId"
          variant="primary"
          :to="{ name: 'procedure', params: { id: opened.procedureId } }"
        >
          {{ t("databases.seeProcedure") }}
        </UiButton>
        <UiButton variant="ghost" @click="opened = undefined">{{ t("kit.close") }}</UiButton>
      </template>
    </UiSheet>

    <UiSheet v-model:open="openedCopySheet" :title="t('databases.restoredName')">
      <template v-if="openedCopy">
        <div class="databases__copy-name">
          <span class="mono">{{ openedCopy.name }}</span>
          <UiCopyValue
            :value="openedCopy.name"
            :label="t('kit.copyNamed', { name: openedCopy.name })"
            variant="button"
          />
        </div>
        <UiProperties>
          <UiProperty :label="t('databases.original')">
            <DatabasePlace
              :name="openedCopy.databaseName"
              :place="openedCopy.databasePlace"
              :host="openedCopy.databaseHost"
            />
          </UiProperty>
          <UiProperty :label="t('databases.atMinute')">
            <span class="databases__minute">
              {{ weekdayAndClock(openedCopy.target) }}
              <span class="mono subtle small">{{ t("kit.utc", { time: utcClock(openedCopy.target) }) }}</span>
            </span>
          </UiProperty>
          <UiProperty v-if="openedCopy.workingSince" :label="t('databases.repointedLabel')">
            {{ weekdayDay(openedCopy.workingSince) }}
          </UiProperty>
          <UiProperty v-else-if="openedCopy.keepUntil" :label="t('databases.keepUntil')">
            {{ weekdayDay(openedCopy.keepUntil) }}
            <UiStatus v-if="keptPast(openedCopy)" tone="warn">{{ t("databases.keepPast") }}</UiStatus>
          </UiProperty>
          <UiProperty :label="t('databases.server')">{{ serverOfCopy(openedCopy) }}</UiProperty>
        </UiProperties>
      </template>
      <template #actions>
        <UiButton v-if="openedCopy?.state === 'restored'" @click="openedCopy && keepLonger(openedCopy)">
          {{ t("databases.keepLonger") }}
        </UiButton>
        <UiButton v-if="openedCopy" variant="ghost" :to="{ name: 'procedure', params: { id: openedCopy.id } }">
          {{ t("databases.seeRestore") }}
        </UiButton>
        <p class="subtle small databases__computer">{{ t("databases.phoneComputer") }}</p>
      </template>
    </UiSheet>
  </template>

  <template v-else>
    <UiSection
      class="databases__section"
      :title="t('databases.protectedShort')"
      :count="databases.length > 0 ? countOf(databases.length) : undefined"
      :aside="false"
    >
      <UiSkeleton v-if="!loaded" :lines="3" />
      <UiEmptyState
        v-else-if="databases.length === 0"
        icon="shield"
        framed
        :title="t('databases.noneTitle')"
        :text="
          mode === 'manual'
            ? t('databases.noneManual')
            : hasPlatformKey
              ? t('databases.noneText', { platform: platformName })
              : t('databases.noneKey', { platform: platformName })
        "
      />
      <div v-else class="databases__frame">
        <UiTable
          :caption="t('databases.protectedTitle')"
          :columns="columns"
          :rows="databases"
          :row-key="(database) => database.id"
          :row-attributes="(database) => ({ 'data-database': database.id })"
          data-testid="databases"
        >
          <template #cell-name="{ row }">
            <strong>{{ row.name }}</strong>
            <span class="muted small databases__engine">{{ engineOf(row) }}</span>
          </template>
          <template #cell-server="{ row }">{{ server(row.serverName) }}</template>
          <template #cell-place="{ row }">
            <span :class="{ 'mono small muted': row.place.length === 0 }" data-testid="place">{{ placeOf(row) }}</span>
          </template>
          <template #cell-state="{ row }">
            <UiStatus :tone="STATES[row.state][1]">{{ t(STATES[row.state][0]) }}</UiStatus>
          </template>
          <template #cell-kept="{ row }">
            <span v-if="keptOf(row)" data-testid="kept">
              {{ keptOf(row)?.kept }}
              <span v-if="keptOf(row)?.erased" class="subtle small block">{{ keptOf(row)?.erased }}</span>
            </span>
          </template>
          <template #cell-since="{ row }">
            <UiRelativeTime v-if="row.state === 'activating'" :time="row.createdAt" />
            <template v-else>{{ shortDay(row.createdAt) }}</template>
          </template>
          <template #cell-action="{ row }">
            <div class="databases__actions">
              <UiButton
                v-if="row.procedureId"
                variant="ghost"
                size="sm"
                :to="{ name: 'procedure', params: { id: row.procedureId } }"
              >
                {{ t("databases.seeProcedure") }}<UiIcon name="chevronRight" :size="14" />
              </UiButton>
              <template v-else>
                <UiButton
                  v-if="row.state === 'protected' || row.state === 'abandoned'"
                  size="sm"
                  icon="restore"
                  :to="{ name: 'restore-database', params: { id: row.id } }"
                  data-testid="restore"
                >
                  {{ t("databases.restore") }}
                </UiButton>
                <UiMenu :label="t('databases.more', { name: labelOf(row) })" :items="databaseActions(row)" />
              </template>
            </div>
          </template>
        </UiTable>
        <p v-if="placeMissing && platformLoaded" class="databases__note" data-testid="place-unknown">
          <UiIcon name="info" :size="14" />{{ placeNote }}
        </p>
      </div>
    </UiSection>

    <UiSection
      v-if="shownRestored.length > 0"
      class="databases__section"
      :title="t('databases.restoredShort')"
      :description="t('databases.restoredShortIntro')"
      :aside="false"
    >
      <ErrorMessage :code="restoredError" />
      <div class="databases__frame">
        <UiTable
          :caption="t('databases.restoredTitle')"
          :columns="restoredColumns"
          :rows="shownRestored"
          :row-key="(copy) => copy.id"
          :row-attributes="(copy) => ({ 'data-restored': copy.name })"
          data-testid="restored-databases"
        >
          <template #cell-name="{ row }">
            <strong class="mono">{{ row.name }}</strong>
            <UiText
              text="databases.restoredFromAt"
              :values="{ time: dayAndClock(row.target) }"
              class="small subtle block"
            >
              <template #name
                ><strong class="databases__original">{{ row.databaseName }}</strong></template
              >
            </UiText>
            <span class="small subtle block" data-testid="place">{{
              placeText({ place: row.databasePlace, host: row.databaseHost })
            }}</span>
          </template>
          <template #cell-state="{ row }">
            <UiStatus :tone="RESTORED_STATES[row.state][1]">{{ t(RESTORED_STATES[row.state][0]) }}</UiStatus>
          </template>
          <template #cell-keep="{ row }">
            <template v-if="row.workingSince">{{
              t("databases.repointedOn", { date: shortDay(row.workingSince) })
            }}</template>
            <template v-else-if="row.keepUntil !== null">
              {{ t("databases.keptUntil", { date: shortDay(row.keepUntil) }) }}
              <UiStatus v-if="keptPast(row)" tone="warn">{{ t("databases.keepPast") }}</UiStatus>
            </template>
          </template>
          <template #cell-action="{ row }">
            <div class="databases__actions">
              <UiButton
                v-if="row.state === 'restoring' || row.state === 'discarding' || row.switchover !== null"
                variant="ghost"
                size="sm"
                :to="{ name: 'procedure', params: { id: row.switchover?.id ?? row.discard ?? row.id } }"
                data-testid="follow"
              >
                {{ t("databases.seeProcedure") }}<UiIcon name="chevronRight" :size="14" />
              </UiButton>
              <template v-else>
                <UiMenu v-if="row.state === 'restored'" :label="t('databases.switchOver')" :items="switchovers(row)">
                  <UiButton size="sm" icon="switch" data-testid="switch-over">
                    {{ t("databases.switchOver") }}<UiIcon name="chevronDown" :size="14" />
                  </UiButton>
                </UiMenu>
                <UiMenu :label="t('databases.more', { name: row.name })" :items="restoredActions(row)" />
              </template>
            </div>
          </template>
        </UiTable>
      </div>
    </UiSection>

    <UiSection
      class="databases__section"
      :title="platformTitle"
      :count="platformLoaded && !platformError && unprotected.length > 0 ? unprotectedCount : undefined"
      :aside="false"
    >
      <UiSkeleton v-if="!platformLoaded" :lines="3" />
      <UiEmptyState
        v-else-if="!hasPlatformKey"
        icon="key"
        framed
        :title="t('databases.keyTitle', { platform: platformName })"
        :text="
          keySealed
            ? t('databases.keySealedText', { platform: platformName })
            : t('databases.keyText', { platform: platformName })
        "
      >
        <UiButton v-if="keySealed" icon="key" :loading="busy" data-testid="open-platform-key" @click="openPlatformKey">
          {{ t("settings.unlockAndHandOver") }}
        </UiButton>
        <UiButton v-else :to="{ name: 'settings' }">{{ t("databases.accessSettings") }}</UiButton>
        <ErrorMessage :code="keyError" />
      </UiEmptyState>
      <UiEmptyState
        v-else-if="platformError === 'manual_mode_not_supported'"
        icon="list"
        framed
        :title="t('databases.manualTitle')"
        :text="t('databases.manualText', { platform: platformName })"
      />
      <ErrorMessage v-else-if="platformError" :code="platformError" />
      <UiEmptyState
        v-else-if="platform.length === 0"
        icon="database"
        framed
        :title="t('databases.platformNoneTitle', { platform: platformName })"
        :text="t('databases.platformNoneText', { platform: platformName })"
      >
        <UiButton variant="ghost" :to="{ name: 'settings' }">{{ t("databases.accessSettings") }}</UiButton>
      </UiEmptyState>
      <UiEmptyState
        v-else-if="unprotected.length === 0"
        icon="check"
        framed
        :title="t('databases.allProtectedTitle')"
        :text="t('databases.allProtectedText', { platform: platformName })"
      />
      <div v-else class="databases__frame">
        <UiTable
          :caption="t('databases.toProtect', { platform: platformName })"
          :columns="platformColumns"
          :rows="unprotected"
          :row-key="(database) => database.ref"
          :row-attributes="(database) => ({ 'data-platform-database': database.name })"
          data-testid="platform-databases"
        >
          <template #cell-name="{ row }">
            <strong>{{ row.name }}</strong>
          </template>
          <template #cell-image="{ row }"
            ><span class="mono small">{{ row.image }}</span></template
          >
          <template #cell-server="{ row }">{{ server(row.serverName) }}</template>
          <template #cell-place="{ row }">{{ placeText({ place: row.place, host: null }) }}</template>
          <template #cell-action="{ row }">
            <UiButton size="sm" icon="shield" :to="{ name: 'protect', params: { ref: row.ref } }">
              {{ t("databases.protect") }}
            </UiButton>
          </template>
        </UiTable>
      </div>
    </UiSection>
  </template>

  <RepointDialog v-model="repointing" @started="followRepoint" />

  <DatabaseRetentionDialog v-model="keeping" :retention="retention" @changed="loadRetention" />
  <RenameDialog
    v-model="renaming"
    :platform-name="platformName"
    :sealed="mode === 'sealed'"
    :key-needed="keySealed"
    @renamed="readAfterRename"
  />

  <UiConfirmDialog
    v-model:open="discardOpen"
    :title="t('databases.discardTitle', { name: discardingName })"
    :description="discarding?.state === 'working' ? t('databases.discardWorkingIntro') : t('databases.discardIntro')"
    :name="discardingName"
    :confirm-label="t('databases.discardConfirm')"
    :busy="busy"
    @confirm="discard"
  >
    <UiProperties v-if="discarding">
      <UiProperty :label="t('databases.original')">
        <DatabasePlace
          :name="discarding.databaseName"
          :place="discarding.databasePlace"
          :host="discarding.databaseHost"
        />
      </UiProperty>
    </UiProperties>
    <ErrorMessage :code="dialogError" />
  </UiConfirmDialog>

  <UiDialog
    :open="deactivating !== undefined"
    :title="t('databases.deactivateTitle', { name: deactivatingName })"
    :description="t('databases.deactivateIntro')"
    @update:open="(value) => (deactivating = value ? deactivating : undefined)"
  >
    <div class="stack-sm">
      <UiProperties v-if="deactivating">
        <UiProperty :label="t('databases.place')">
          <DatabasePlace :place="deactivating.place" :host="deactivating.host" />
        </UiProperty>
      </UiProperties>
      <UiCheckbox
        v-model="removeSettings"
        :label="t('databases.removeSettings')"
        :hint="t('databases.removeSettingsHint')"
      />
      <ErrorMessage :code="dialogError" />
    </div>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="deactivating = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton variant="primary" :loading="busy" @click="deactivate">{{ t("databases.deactivateConfirm") }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.block {
  display: block;
}

/* The board frames each list: a card around the table, its rows apart from the page. */
.databases__frame {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}

.databases__frame :deep(.ui-table) {
  margin: 0;
}

.databases__frame :deep(th:first-child),
.databases__frame :deep(td:first-child) {
  padding-left: 20px;
}

.databases__frame :deep(th:last-child),
.databases__frame :deep(td:last-child) {
  padding-right: 16px;
}

.databases__frame :deep(tr:last-child td) {
  border-bottom: 0;
}

.databases__note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}

.databases__note :deep(.ui-icon) {
  flex: none;
  margin-top: 3px;
}

.databases__engine {
  margin-left: 8px;
}

.databases__original {
  color: var(--text);
}

.databases__actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.databases__guide {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  color: var(--text);
  text-decoration: none;
  white-space: nowrap;
}

.databases__guide:hover {
  text-decoration: underline;
}

.databases__phone-note {
  display: flex;
  gap: 10px;
  margin: 20px 0 0;
  font-size: 13px;
  color: var(--muted);
}

.databases__phone-note svg {
  flex: none;
  margin-top: 2px;
}

.databases__warn {
  color: var(--warn);
}

.databases__copy-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
  font-size: 16px;
  font-weight: 600;
}

.databases__minute {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
}

.databases__computer {
  margin: 0;
  text-align: center;
}

/* The board sets the page's sections apart by space alone, each description beside its title. */
@media (width > 760px) {
  .page-head {
    margin-bottom: 28px;
  }
}

.databases__section {
  padding: 0 0 40px;
  border-top: 0;
}

.databases__section :deep(.ui-section__intro) {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
}
</style>
