<script setup lang="ts">
// What a restored database holds once open (section 3.3 of the architecture, docs/adr/0033), below its card: each
// table with its number of rows, to check it before using it, the first ones and the others on request; and, beside
// them, what differs from the original: what it was started without, the libraries it loads, what the restore left
// out. Nothing here is secret: names of tables and settings, and counts.
import { computed, ref } from "vue";

import type { RestoredDatabase, RestoredTable } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { loadedLibraries, settingsOfEveryCopy } from "../restore-summary.js";
import {
  type BulletItem,
  type TableColumn,
  UiBanner,
  UiBulletList,
  UiButton,
  UiDisclosure,
  UiEmptyState,
  UiTable,
} from "../kit/index.js";

const props = withDefaults(defineProps<{ restored: RestoredDatabase; platform: string; phone?: boolean }>(), {
  phone: false,
});
const { t, locale } = useTexts();

/** The tables shown before the person asks for them all; on a phone, the first ones only, the others on a computer. */
const FIRST = 6;
const ON_PHONE = 3;
const phoneTables = computed(() => (props.restored.summary?.tables ?? []).slice(0, ON_PHONE));
const phoneOthers = computed(
  () =>
    (props.restored.summary?.tables.length ?? 0) - phoneTables.value.length + (props.restored.summary?.moreTables ?? 0),
);
const all = ref(false);
const tables = computed(() => {
  const listed = [...(props.restored.summary?.tables ?? [])];
  return all.value ? listed : listed.slice(0, FIRST);
});
const hidden = computed(() => (props.restored.summary?.tables.length ?? 0) > FIRST);
const rows = (table: RestoredTable) =>
  table.rows === undefined ? t("procedure.summaryRowsUnknown") : new Intl.NumberFormat(locale.value).format(table.rows);

const columns = computed<TableColumn[]>(() => [
  { key: "database", label: t("procedure.summaryDatabase") },
  { key: "schema", label: t("procedure.summarySchema") },
  { key: "table", label: t("procedure.summaryTable") },
  { key: "rows", label: t("procedure.summaryRows"), align: "end" },
]);

/**
 * The settings every restored database runs with, as it reads them, in one line: information, since the restore sets
 * them whatever the original sets, and they may well match it.
 */
const keptOff = computed(() => {
  const items = settingsOfEveryCopy(props.restored.summary?.keptOff ?? []);
  if (items.length === 0) {
    return undefined;
  }
  const settings = new Intl.ListFormat(locale.value, { type: "conjunction" }).format(
    items.map((item) => `${item.setting} = ${item.value === "" ? "''" : item.value}`),
  );
  return t("procedure.summaryKeptOff", { settings });
});
/**
 * The libraries the restored database loads, said apart since they come from the original. Nothing when it loads
 * none: an original without any lost nothing, and the summary does not suggest it did.
 */
const libraries = computed(() => {
  const names = loadedLibraries(props.restored.summary?.keptOff ?? []);
  return names.length === 0
    ? undefined
    : t("procedure.summaryLibraries", {
        libraries: new Intl.ListFormat(locale.value, { type: "conjunction" }).format(names),
      });
});

/** What the restore left out of the original, one line each: worth a look before the restored database is used. */
const leftOut = computed(() => {
  const summary = props.restored.summary;
  if (summary === null) {
    return [];
  }
  return [
    ...summary.secretCommands.map((setting) => t("procedure.summarySecretCommand", { setting })),
    ...summary.leftOutVariables.map((name) => t("procedure.summaryLeftOutVariable", { name })),
    ...summary.subscriptions.map((item) =>
      t("procedure.summarySubscription", { subscription: item.subscription, database: item.database }),
    ),
    ...(summary.moreSubscriptions > 0
      ? [t("procedure.summaryMoreSubscriptions", { count: summary.moreSubscriptions })]
      : []),
  ];
});

/** What differs from the original, one sentence each. */
const differences = computed<BulletItem[]>(() => [
  ...(keptOff.value === undefined ? [] : [{ text: keptOff.value, kind: "kept-off" }]),
  ...(libraries.value === undefined ? [] : [{ text: libraries.value, kind: "libraries" }]),
  ...leftOut.value.map((text) => ({ text, kind: "left-out" })),
]);
</script>

<template>
  <div v-if="phone" class="restore-summary-phone">
    <section aria-labelledby="restore-summary-title" class="restore-summary__tables">
      <header class="restore-summary__head restore-summary__head--phone">
        <h2 id="restore-summary-title" class="restore-summary__title">{{ t("procedure.summaryTitlePhone") }}</h2>
        <span v-if="restored.summary" class="subtle small">{{
          t("procedure.summaryCount", {
            count: restored.summary.tables.length + restored.summary.moreTables,
          })
        }}</span>
      </header>
      <p class="subtle small">{{ t("procedure.summaryIntro") }}</p>
      <UiBanner v-if="restored.summary === null" tone="warn">{{
        t("procedure.summaryMissing", { platform })
      }}</UiBanner>
      <template v-else>
        <UiBanner v-if="restored.summary.partial" tone="warn" data-testid="summary-partial">{{
          t("procedure.summaryPartial", { platform })
        }}</UiBanner>
        <ul class="restore-summary__list" data-testid="restore-summary">
          <li v-for="table in phoneTables" :key="`${table.database}.${table.schema}.${table.table}`">
            <span class="mono">{{ table.schema }}.{{ table.table }}</span>
            <span :class="['mono', { subtle: table.rows === undefined }]">{{ rows(table) }}</span>
          </li>
        </ul>
        <p v-if="phoneOthers > 0" class="subtle small">
          {{ t("procedure.summaryOnComputer", { count: phoneOthers }) }}
        </p>
        <UiDisclosure v-if="differences.length > 0" :label="t('procedure.differencesPhone')">
          <UiBulletList :groups="[{ items: differences }]" />
        </UiDisclosure>
      </template>
    </section>
  </div>
  <div v-else class="restore-summary">
    <section class="restore-summary__tables" aria-labelledby="restore-summary-title">
      <header class="restore-summary__head">
        <h2 id="restore-summary-title" class="restore-summary__title">{{ t("procedure.summaryTitle") }}</h2>
        <span class="subtle small">{{ t("procedure.summaryIntro") }}</span>
      </header>
      <UiBanner v-if="restored.summary === null" tone="warn">{{
        t("procedure.summaryMissing", { platform })
      }}</UiBanner>
      <template v-else>
        <UiBanner v-if="restored.summary.partial" tone="warn" data-testid="summary-partial">{{
          t("procedure.summaryPartial", { platform })
        }}</UiBanner>
        <!-- A partial summary without a table read says nothing of the tables: its banner says it is incomplete. -->
        <UiEmptyState
          v-if="restored.summary.tables.length === 0 && !restored.summary.partial"
          :text="t('procedure.summaryEmpty')"
        />
        <UiTable
          v-else-if="restored.summary.tables.length > 0"
          :caption="t('procedure.summaryTitle')"
          :columns="columns"
          :rows="tables"
          :row-key="(table) => `${table.database}.${table.schema}.${table.table}`"
          :row-attributes="(table) => ({ 'data-table': table.table })"
          data-testid="restore-summary"
        >
          <template #cell-database="{ row }"
            ><span class="mono">{{ row.database }}</span></template
          >
          <template #cell-schema="{ row }"
            ><span class="mono subtle">{{ row.schema }}</span></template
          >
          <template #cell-table="{ row }"
            ><span class="mono">{{ row.table }}</span></template
          >
          <template #cell-rows="{ row }"
            ><span :class="['mono', { subtle: row.rows === undefined }]">{{ rows(row) }}</span></template
          >
        </UiTable>
        <div v-if="hidden" class="restore-summary__more">
          <UiButton
            variant="ghost"
            size="sm"
            :icon="all ? 'chevronUp' : 'chevronDown'"
            :aria-expanded="all"
            data-testid="summary-all"
            @click="all = !all"
          >
            {{
              all ? t("procedure.summaryFewer") : t("procedure.summaryAll", { count: restored.summary.tables.length })
            }}
          </UiButton>
        </div>
        <p v-if="restored.summary.moreTables > 0 && !restored.summary.partial" class="subtle small">
          {{ t("procedure.summaryMore", { count: restored.summary.moreTables }) }}
        </p>
      </template>
    </section>
    <section
      v-if="restored.summary !== null && differences.length > 0"
      class="restore-summary__differences"
      aria-labelledby="restore-differences-title"
      data-testid="summary-differences"
    >
      <h2 id="restore-differences-title" class="restore-summary__title">{{ t("procedure.differencesTitle") }}</h2>
      <div class="restore-summary__frame">
        <UiBulletList :groups="[{ items: differences }]" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.restore-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 420px;
  gap: 24px;
  align-items: start;
  margin-top: 32px;
}

.restore-summary__tables,
.restore-summary__differences {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.restore-summary__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 12px;
}

.restore-summary__title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

.restore-summary__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.restore-summary__list li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
}

.restore-summary__head--phone {
  justify-content: space-between;
}

.restore-summary__frame {
  padding: 16px 20px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

@media (width < 1100px) {
  .restore-summary {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
