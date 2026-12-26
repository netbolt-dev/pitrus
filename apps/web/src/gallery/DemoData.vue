<script setup lang="ts">
// The examples of the data and the navigation of the kit.
import { computed, ref } from "vue";

import { useTexts } from "../i18n/index.js";
import {
  useCommandKeys,
  confirmWithToast,
  type BulletGroup,
  type Day,
  type DayPart,
  type MenuAction,
  type Step,
  type TapItem,
  type TableColumn,
  type TableSort,
  type Tone,
  UiAvatar,
  UiBreadcrumbs,
  UiBulletList,
  UiButton,
  UiCard,
  UiCopyValue,
  UiDayBand,
  UiDayBar,
  UiDisclosure,
  UiIcon,
  UiIconButton,
  UiJourney,
  UiKbd,
  UiMenu,
  UiNavDrawer,
  UiPageHeader,
  UiProperties,
  UiProperty,
  UiQrCode,
  UiRelativeTime,
  UiSecretField,
  UiSection,
  UiSectionNav,
  UiTapList,
  UiStat,
  UiStatus,
  UiSteps,
  UiSubjectHeader,
  UiTable,
  UiTabs,
  UiText,
  UiTextField,
  UiThemeToggle,
} from "../kit/index.js";
import type { PageId } from "./pages.js";
import { useGalleryTexts } from "./texts.js";

defineProps<{ page: PageId }>();
const { t } = useGalleryTexts();
const interfaceTexts = useTexts();

const MINUTE = 60_000;
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
const shortcut = useCommandKeys();
const SERVER = "app-1";

interface Row {
  name: string;
  state: "ok" | "warn" | "err";
  size: string;
  lastBackup: string;
}
const ALL_ROWS: Row[] = [
  { name: "orders-prod", state: "ok", size: "12.4", lastBackup: ago(0.2) },
  { name: "billing", state: "err", size: "3.1", lastBackup: ago(720) },
  { name: "analytics", state: "warn", size: "28.9", lastBackup: ago(95) },
  { name: "auth", state: "ok", size: "0.4", lastBackup: ago(2) },
  { name: "catalog", state: "ok", size: "1.7", lastBackup: ago(8) },
  { name: "events", state: "ok", size: "6.2", lastBackup: ago(1) },
  { name: "inventory", state: "ok", size: "2.3", lastBackup: ago(4) },
];
const shown = ref(5);
const rows = computed(() => ALL_ROWS.slice(0, shown.value));
const sort = ref<TableSort | undefined>({ key: "name", direction: "ascending" });
const columns = computed<TableColumn[]>(() => [
  { key: "name", label: t("demo.name"), sortable: true },
  { key: "state", label: t("demo.state") },
  { key: "size", label: t("demo.size"), sortable: true, align: "end", mono: true },
  { key: "lastBackup", label: t("demo.lastBackupColumn"), sortable: true },
  { key: "actions", label: t("demo.rowActions"), hideLabel: true, align: "end" },
]);
// The same rows, framed and grouped by server, the first one opened onto its day: as the overview shows them.
const GROUPED = ALL_ROWS.slice(0, 4);
const serverOf = (row: Row) => (GROUPED.indexOf(row) < 2 ? SERVER : "app-2");
const openedRow = ref<string | undefined>(GROUPED[0]?.name);
const groupedColumns = computed<TableColumn[]>(() => [
  { key: "name", label: t("demo.name") },
  { key: "state", label: t("demo.state") },
  { key: "lastBackup", label: t("demo.lastBackupColumn") },
  { key: "open", label: t("demo.rowActions"), hideLabel: true, align: "end" },
]);
const DAY_PARTS: DayPart[] = [
  { start: 0, end: 1002, tone: "ok" },
  { start: 1002, end: 1013, tone: "err" },
  { start: 1013, end: 1060, tone: "ok" },
];
const BACKUP_MARKS: DayPart[] = [
  { start: 186, tone: "ok" },
  { start: 870, tone: "err" },
  { start: 1060, tone: "ok" },
];

const STATES: Record<Row["state"], { tone: Tone; key: "demo.stateProtected" | "demo.stateLate" | "demo.stateFailed" }> =
  {
    ok: { tone: "ok", key: "demo.stateProtected" },
    warn: { tone: "warn", key: "demo.stateLate" },
    err: { tone: "err", key: "demo.stateFailed" },
  };
const toast = (message: string) => () => {
  confirmWithToast(message);
};
const rowActions = (row: Row): MenuAction[] => [
  { label: t("demo.edit"), select: toast(row.name) },
  { label: t("demo.delete"), select: toast(row.name), danger: true, confirms: true },
];

const here = (tab: string) => ({ name: "gallery", params: { page: "tabs" }, hash: `#${tab}` });
const tabs = computed(() => [
  { label: t("demo.tabOverview"), to: { name: "gallery", params: { page: "tabs" } } },
  { label: t("demo.tabBackups"), to: here("backups") },
  { label: t("demo.tabRestores"), to: here("restores") },
  { label: t("demo.tabSettings"), to: here("settings") },
]);
const crumbs = computed(() => [
  { label: t("demo.overview"), to: { name: "gallery", params: { page: "pageHeader" } } },
  { label: t("demo.databases"), to: { name: "gallery", params: { page: "table" } } },
  { label: "orders-prod" },
]);
const steps = computed<Step[]>(() => [
  { label: t("demo.stepPrepare"), state: "done" },
  { label: t("demo.stepFetch"), state: "done", detail: t("demo.stepFetchDetail") },
  { label: t("demo.stepReplay"), state: "current", detail: t("demo.stepReplayDetail") },
  { label: t("demo.stepCheck"), state: "todo" },
  { label: t("demo.stepSwitch"), state: "todo" },
]);
const ready = computed<Step[]>(() => [
  { label: t("demo.stepPrepare"), state: "next" },
  { label: t("demo.stepFetch"), state: "todo" },
  { label: t("demo.stepReplay"), state: "todo" },
]);
const waiting = computed<Step[]>(() => [
  { label: t("demo.stepPrepare"), state: "done", note: t("demo.stepNote") },
  { label: t("demo.stepFetch"), state: "skipped" },
  { label: t("demo.stepConfirm"), state: "waiting", key: "confirm" },
  { label: t("demo.stepCheck"), state: "todo" },
]);
const QR_TEXT = "https://pitrus.dev";
const journey = computed(() => [
  { label: t("demo.journeyAccount"), note: t("demo.journeyMandatory") },
  { label: t("demo.journeyCodes"), note: t("demo.journeyMandatory") },
  { label: t("demo.journeyKeys"), note: t("demo.journeyMandatory") },
  { label: t("demo.journeyAlerts"), note: t("demo.journeyOptional") },
]);
const LEGEND = [
  { tone: "ok", key: "demo.legendOk" },
  { tone: "warn", key: "demo.legendGap" },
  { tone: "err", key: "demo.legendNone" },
  { tone: "none", key: "demo.legendOut" },
  { tone: "gone", key: "demo.legendGone" },
] as const;
const TONES: Day["tone"][] = [
  "gone",
  "gone",
  "none",
  "ok",
  "ok",
  "ok",
  "ok",
  "ok",
  "warn",
  "ok",
  "ok",
  "ok",
  "err",
  "ok",
];
const days = computed<Day[]>(() =>
  TONES.map((tone, index) => {
    const day = new Intl.DateTimeFormat(interfaceTexts.locale.value, { day: "numeric", month: "short" }).format(
      new Date(now - (TONES.length - 1 - index) * 24 * 60 * MINUTE),
    );
    const state = t(LEGEND.find((entry) => entry.tone === tone)?.key ?? "demo.legendOk");
    return { key: String(index), tone, label: t("demo.dayTip", { day, state }), tip: t("demo.dayTip", { day, state }) };
  }),
);
const chosenDay = ref<string | undefined>("8");
const chosen = computed(() => days.value.find((day) => day.key === chosenDay.value));
const drawer = ref(false);
const drawerLabels = computed(() => ({
  open: interfaceTexts.t("nav.menu"),
  close: interfaceTexts.t("nav.closeMenu"),
}));
const PEOPLE = ["Ada Lovelace", "Grace Hopper"] as const;
/** What a switchover shows before it is confirmed, then what a check found. */
const bullets = computed<BulletGroup[]>(() => [
  { title: t("demo.bulletLost"), tone: "err", items: [{ text: t("demo.bulletLostText") }] },
  {
    title: t("demo.bulletDoes"),
    tone: "warn",
    items: [{ text: t("demo.bulletDoesText"), details: ["storefront", "order-worker"] }],
  },
  { title: t("demo.bulletStays"), tone: "ok", items: [{ text: t("demo.bulletStaysText") }] },
]);
const checkRows = computed<BulletGroup[]>(() => [
  {
    items: [
      { text: t("demo.bulletRowDatabase"), aside: t("demo.bulletRowSize"), tone: "none" },
      { text: t("demo.bulletRowSessions"), tone: "warn", details: ["storefront", "order-worker"] },
      { text: t("demo.bulletRowSpace"), tone: "ok" },
    ],
  },
]);
const DATABASE = "orders-prod";
const failed = computed<Step[]>(() => [
  { label: t("demo.stepPrepare"), state: "done" },
  { label: t("demo.stepFetch"), state: "failed", detail: t("demo.stepFailedDetail") },
  { label: t("demo.stepReplay"), state: "todo" },
]);

const tapped = ref<string | undefined>();
const tapItems = computed<TapItem[]>(() => [
  {
    key: "orders-prod",
    title: "orders-prod",
    detail: "prod-1",
    status: { tone: "ok", label: t("demo.stateProtected") },
  },
  { key: "billing", title: "billing", detail: "prod-1", status: { tone: "warn", label: t("demo.stateLate") } },
  {
    key: "wiki",
    title: "wiki",
    detail: "data-2",
    code: "wiki-restored-1222",
    status: { tone: "err", label: t("demo.stateFailed") },
  },
]);
</script>

<template>
  <div class="demo">
    <UiPageHeader v-if="page === 'pageHeader'" :title="t('demo.pageTitle')" :subtitle="t('demo.pageSubtitle')">
      <template #meta>{{ t("demo.pageMeta") }}</template>
      <template #actions>
        <UiButton variant="primary" icon="restore">{{ t("demo.restore") }}</UiButton>
      </template>
      <template #stats>
        <UiStat :label="t('demo.window')" :value="t('demo.windowValue')" :detail="t('demo.windowDetail')" accent />
        <UiStat :label="t('demo.lastPoint')" :value="t('demo.lastPointValue')" />
        <UiStat :label="t('demo.stored')" :value="t('demo.storedValue')" :detail="t('demo.storedDetail')" />
      </template>
    </UiPageHeader>

    <template v-else-if="page === 'stat'">
      <div class="ui-stats">
        <UiStat :label="t('demo.window')" :value="t('demo.windowValue')" :detail="t('demo.windowDetail')" accent />
        <UiStat :label="t('demo.lastPoint')" :value="t('demo.lastPointValue')" />
        <UiStat :label="t('demo.stored')" :value="t('demo.storedValue')" :detail="t('demo.storedDetail')" />
      </div>
      <div class="ui-stats ui-stats--framed">
        <UiStat :label="t('demo.window')" :value="t('demo.windowValue')" :detail="t('demo.windowDetail')" />
        <UiStat :label="t('demo.lastPoint')" :value="t('demo.lastPointValue')" />
        <UiStat :label="t('demo.failures')" value="2" :detail="t('demo.failuresDetail')" tone="err" />
      </div>
    </template>

    <UiProperties v-else-if="page === 'properties'" :title="t('demo.properties')">
      <template #action>
        <UiButton variant="ghost" size="sm">{{ t("demo.edit") }}</UiButton>
      </template>
      <UiProperty :label="t('demo.state')"
        ><UiStatus>{{ t("demo.stateProtected") }}</UiStatus></UiProperty
      >
      <UiProperty :label="t('demo.server')"
        ><span class="mono">{{ SERVER }}</span></UiProperty
      >
      <UiProperty :label="t('demo.schedule')">{{ t("demo.scheduleValue") }}</UiProperty>
      <UiProperty :label="t('demo.retention')">{{ t("demo.retentionValue") }}</UiProperty>
      <UiProperty :label="t('demo.created')"><UiRelativeTime :time="ago(4 * 24 * 60)" /></UiProperty>
    </UiProperties>

    <template v-else-if="page === 'table'">
      <UiTable
        v-model:sort="sort"
        :caption="t('demo.tableCaption')"
        :columns="columns"
        :rows="rows"
        :row-key="(row) => row.name"
        :more="shown < ALL_ROWS.length"
        @more="shown = ALL_ROWS.length"
      >
        <template #cell-name="{ row }">
          <RouterLink class="mono" :to="{ name: 'gallery', params: { page: 'properties' } }">{{ row.name }}</RouterLink>
        </template>
        <template #cell-state="{ row }">
          <UiStatus :tone="STATES[row.state].tone">{{ t(STATES[row.state].key) }}</UiStatus>
        </template>
        <template #cell-lastBackup="{ row }">
          <UiRelativeTime :time="row.lastBackup" />
        </template>
        <template #cell-actions="{ row }">
          <UiMenu :label="t('demo.actions', { name: row.name })" :items="rowActions(row)" />
        </template>
      </UiTable>
      <UiTable
        framed
        :caption="t('demo.tableCaption')"
        :columns="groupedColumns"
        :rows="GROUPED"
        :row-key="(row) => row.name"
        :group-of="serverOf"
        :opened="(row) => row.name === openedRow"
      >
        <template #group="{ group }">
          <span class="demo-row"
            ><UiIcon name="agent" :size="14" class="subtle" /><strong>{{ group }}</strong></span
          >
        </template>
        <template #cell-name="{ row }"
          ><span class="mono">{{ row.name }}</span></template
        >
        <template #cell-state="{ row }">
          <UiStatus :tone="STATES[row.state].tone">{{ t(STATES[row.state].key) }}</UiStatus>
        </template>
        <template #cell-lastBackup="{ row }"><UiRelativeTime :time="row.lastBackup" /></template>
        <template #cell-open="{ row }">
          <UiIconButton
            :icon="row.name === openedRow ? 'chevronDown' : 'chevronRight'"
            :label="t('demo.openRow', { name: row.name })"
            :aria-expanded="row.name === openedRow"
            @click="openedRow = row.name === openedRow ? undefined : row.name"
          />
        </template>
        <template #detail>
          <UiDayBand :label="t('demo.dayBandLabel')" :parts="DAY_PARTS" />
        </template>
        <template #footer>
          <span v-for="entry in LEGEND" :key="entry.tone" class="demo-legend">
            <span :class="['ui-day-bar__swatch', `ui-day-bar__day--${entry.tone}`]" />{{ t(entry.key) }}
          </span>
        </template>
      </UiTable>
    </template>

    <UiTabs v-else-if="page === 'tabs'" :label="t('demo.tabsLabel')" :links="tabs" />

    <UiBreadcrumbs v-else-if="page === 'breadcrumbs'" :links="crumbs" />

    <template v-else-if="page === 'steps'">
      <UiSteps :label="t('demo.stepsLabel')" :steps="steps" />
      <UiSteps :label="t('demo.stepsLabel')" :steps="ready" />
      <UiSteps :label="t('demo.stepsLabel')" :steps="failed" />
      <UiSteps :label="t('demo.stepsLabel')" :title="t('demo.stepsTitle')" :steps="waiting">
        <template #step-confirm>
          <div class="actions">
            <UiButton variant="primary" size="sm">{{ t("demo.stepAnswer") }}</UiButton>
          </div>
        </template>
      </UiSteps>
    </template>

    <UiSectionNav
      v-else-if="page === 'sectionNav'"
      class="demo-section-nav"
      :label="t('demo.sectionNavLabel')"
      :items="[
        { id: 'demo-nav-storage', label: t('demo.sectionTitle'), state: t('demo.sectionNavSaved'), tone: 'ok' },
        { id: 'demo-nav-alerts', label: t('demo.sectionNavAlerts'), state: t('demo.sectionNavMissing'), tone: 'warn' },
      ]"
    />

    <template v-else-if="page === 'section'">
      <UiSection :title="t('demo.sectionTitle')" :description="t('demo.sectionText')">
        <div class="form">
          <UiTextField :label="t('demo.endpoint')" :hint="t('demo.endpointHint')" type="url" mono />
          <UiSecretField :label="t('demo.accessKey')" kept mono />
        </div>
      </UiSection>
      <UiSection :title="t('demo.databases')" :count="3" :aside="false">
        <p class="subtle">{{ t("demo.sectionCountText") }}</p>
      </UiSection>
      <UiSection
        :title="t('demo.stepSectionDatabase')"
        :description="t('demo.sectionText')"
        :step="{ number: 1, state: 'done' }"
      >
        <p class="subtle">{{ t("demo.sectionCountText") }}</p>
      </UiSection>
      <UiSection :title="t('demo.stepSectionAgent')" :step="{ number: 2, state: 'current' }">
        <p class="subtle">{{ t("demo.sectionCountText") }}</p>
      </UiSection>
      <UiSection :title="t('demo.stepSectionConfirm')" :step="{ number: 3, state: 'todo' }">
        <p class="subtle">{{ t("demo.sectionCountText") }}</p>
      </UiSection>
    </template>

    <UiJourney v-else-if="page === 'journey'" :label="t('demo.journeyLabel')" :steps="journey" :current="1" />

    <div v-else-if="page === 'qrCode'" class="demo-row">
      <UiQrCode :text="QR_TEXT" :label="t('demo.qrCodeLabel')" />
      <UiCopyValue :value="QR_TEXT" :label="t('demo.qrCodeText')" />
    </div>

    <template v-else-if="page === 'dayBar'">
      <UiDayBar v-model="chosenDay" :label="t('demo.dayBarLabel')" :days="days" />
      <p class="small">{{ chosen?.label }}</p>
      <ul class="demo-row small subtle">
        <li v-for="entry in LEGEND" :key="entry.tone" class="demo-legend">
          <span :class="['ui-day-bar__day', `ui-day-bar__day--${entry.tone}`, 'demo-legend__swatch']" />
          {{ t(entry.key) }}
        </li>
      </ul>
    </template>

    <UiSubjectHeader
      v-else-if="page === 'subjectHeader'"
      :kind="t('demo.subjectKind')"
      :title="DATABASE"
      :back="{ label: t('demo.subjectBack'), to: { name: 'gallery', params: { page: 'table' } } }"
    >
      <template #meta>{{ t("demo.subjectMeta") }}</template>
      <template #state
        ><UiStatus tone="info" pill>{{ t("demo.subjectState") }}</UiStatus></template
      >
    </UiSubjectHeader>

    <div v-else-if="page === 'card'" class="demo-cards">
      <UiCard :kicker="t('demo.cardKicker')" tone="warn" :title="t('demo.cardTitle')" :description="t('demo.cardText')">
        <template #actions>
          <UiButton variant="primary" icon="check">{{ t("demo.cardDone") }}</UiButton>
        </template>
      </UiCard>
      <UiCard mark="done" :title="t('demo.cardFinished')" />
      <UiCard tone="err" :title="t('demo.cardBlocked')" :description="t('demo.cardBlockedText')" />
    </div>

    <div v-else-if="page === 'bulletList'" class="demo-cards">
      <UiBulletList :groups="bullets" />
      <UiBulletList :groups="checkRows" rows />
    </div>
    <template v-else-if="page === 'dayBand'">
      <UiDayBand :label="t('demo.dayBandLabel')" :parts="DAY_PARTS" />
      <UiDayBand :label="t('demo.dayBandBackups')" :parts="BACKUP_MARKS" />
    </template>

    <div v-else-if="page === 'avatar'" class="demo-row">
      <span class="demo-row"><UiAvatar :name="PEOPLE[0]" />{{ PEOPLE[0] }}</span>
      <span class="demo-row"><UiAvatar :name="PEOPLE[1]" size="md" />{{ PEOPLE[1] }}</span>
      <span class="demo-row"><UiAvatar absent />{{ t("demo.notSignedIn") }}</span>
    </div>

    <UiText v-else-if="page === 'text'" text="kit.typeToConfirm" tag="p">
      <template #name
        ><code class="mono">{{ DATABASE }}</code></template
      >
    </UiText>

    <div v-else-if="page === 'navDrawer'" class="demo-row">
      <UiNavDrawer v-model:open="drawer" :label="drawerLabels.open" :close-label="drawerLabels.close">
        <template #brand>{{ t("title") }}</template>
        <RouterLink
          class="demo-drawer-link"
          :to="{ name: 'gallery', params: { page: 'pageHeader' } }"
          @click="drawer = false"
        >
          <UiIcon name="home" :size="20" />{{ t("demo.overview") }}
        </RouterLink>
        <RouterLink
          class="demo-drawer-link"
          :to="{ name: 'gallery', params: { page: 'table' } }"
          @click="drawer = false"
        >
          <UiIcon name="database" :size="20" />{{ t("demo.databases") }}
        </RouterLink>
      </UiNavDrawer>
      <span class="subtle">{{ t("demo.drawerText") }}</span>
    </div>

    <div v-else-if="page === 'disclosure'" class="stack">
      <UiDisclosure :label="t('demo.advanced')">
        <UiTextField :label="t('demo.image')" :hint="t('demo.imageHint')" mono />
      </UiDisclosure>
      <UiDisclosure variant="reveal" :lead="t('demo.lostPasskey')" :label="t('demo.useRecoveryCode')">
        <UiTextField :label="t('demo.recoveryCode')" mono />
      </UiDisclosure>
    </div>

    <div v-else-if="page === 'kbd'" class="demo-row">
      <UiButton variant="ghost" icon="search">{{ t("demo.searchShortcut") }}</UiButton>
      <UiKbd :keys="shortcut" />
    </div>

    <div v-else-if="page === 'themeToggle'" class="demo-row">
      <UiThemeToggle />
      <span class="subtle">{{ t("demo.themeText") }}</span>
    </div>
    <div v-else-if="page === 'tapList'" class="demo-phone">
      <UiTapList :title="t('demo.protectedTitle')" :count="3" :items="tapItems" @select="(key) => (tapped = key)" />
      <p v-if="tapped" class="subtle small" data-testid="tapped">{{ t("demo.tapped", { name: tapped }) }}</p>
    </div>
  </div>
</template>
