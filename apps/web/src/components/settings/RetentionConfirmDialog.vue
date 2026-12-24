<script setup lang="ts">
// The confirmation of a change that lets Pitrus delete more than the settings saved (docs/adr/0035, amended on
// 21/12/2026): what it would delete, database by database, then the name of each database that would lose backups,
// each typed; or, when Pitrus cannot tell which, the path of the installation in the bucket. The names come from the
// server, which checks them again. Shared by the storage and the choice of who deletes old backups.
import { computed } from "vue";

import type { RetentionPreview } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type TableColumn, UiConfirmDialog, UiTable } from "../../kit/index.js";
import DatabasePlace from "../DatabasePlace.vue";

const props = defineProps<{ preview: RetentionPreview | undefined; busy: boolean }>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ confirm: [names: string[]] }>();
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

const columns = computed<TableColumn[]>(() => [
  { key: "name", label: t("settings.retentionConfirmDatabase") },
  { key: "chains", label: t("settings.retentionConfirmChainCount"), align: "end" },
  { key: "lost", label: t("settings.retentionConfirmLost") },
]);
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
</script>

<template>
  <UiConfirmDialog
    v-model:open="open"
    :title="t('settings.retentionConfirmTitle')"
    :description="t('settings.retentionConfirmIntro')"
    :names="preview?.confirmation ?? []"
    :confirm-label="t('settings.retentionConfirm')"
    :busy="busy"
    @confirm="(_typed, all) => emit('confirm', all)"
  >
    <div class="lost" data-testid="retention-preview">
      <p v-if="preview && !preview.known" class="small">{{ t("settings.retentionConfirmUnknown") }}</p>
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
  </UiConfirmDialog>
</template>

<style scoped>
.lost {
  margin: 0 0 12px;
}
</style>
