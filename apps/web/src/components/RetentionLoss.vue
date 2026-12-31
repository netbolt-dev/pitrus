<script setup lang="ts">
// What a change of the retention would delete, or stop restoring, database by database (docs/adr/0035, 0063): shown
// before it is confirmed, whoever deletes. The chains are those Pitrus deletes itself: with the bucket's rules, only the
// minutes no longer restorable are known.
import { computed } from "vue";

import type { RetentionPreview } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { type TableColumn, UiTable } from "../kit/index.js";
import DatabasePlace from "./DatabasePlace.vue";

const props = defineProps<{
  preview: RetentionPreview | undefined;
  /** What is said while Pitrus cannot tell which databases would lose backups. */
  unknown: string;
}>();
const { t, locale } = useTexts();

/** A minute as the boards write it in a range, without the year or seconds: "14 déc. 03:02". */
function minute(iso: string): string {
  const at = new Date(iso);
  const day = new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short" }).format(at);
  const time = new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    at,
  );
  return `${day} ${time}`;
}

interface Row {
  readonly key: string;
  readonly name: string;
  readonly place: readonly string[];
  readonly host: string | null;
  readonly chains: number;
  readonly lost: string;
}

const rows = computed<Row[]>(() =>
  (props.preview?.databases ?? []).map((change) => ({
    key: `${change.agent}/${change.database}`,
    name: change.databaseName ?? change.database,
    place: change.databasePlace,
    host: change.databaseHost,
    chains: change.chains,
    lost: change.lostWindow
      .map((range) => t("settings.retentionConfirmRange", { start: minute(range.start), end: minute(range.end) }))
      .join(", "),
  })),
);
const columns = computed<TableColumn[]>(() => [
  { key: "name", label: t("settings.retentionConfirmDatabase") },
  ...(rows.value.some((row) => row.chains > 0)
    ? [{ key: "chains", label: t("settings.retentionConfirmChainCount"), align: "end" } as const]
    : []),
  { key: "lost", label: t("settings.retentionConfirmLost") },
]);
</script>

<template>
  <div class="loss" data-testid="retention-preview">
    <p v-if="preview && !preview.known" class="small loss__unknown">{{ unknown }}</p>
    <UiTable
      v-if="rows.length > 0"
      :caption="t('settings.retentionConfirmCaption')"
      :columns="columns"
      :rows="rows"
      :row-key="(row) => row.key"
    >
      <template #cell-name="{ row }">
        <DatabasePlace :name="row.name" :place="row.place" :host="row.host" />
      </template>
    </UiTable>
  </div>
</template>

<style scoped>
.loss {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.loss__unknown {
  margin: 0;
}
</style>
