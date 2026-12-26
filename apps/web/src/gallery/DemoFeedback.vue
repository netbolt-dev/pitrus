<script setup lang="ts">
// The examples of the overlays and the feedback of the kit.
import { computed, ref } from "vue";

import {
  type ChoiceOption,
  confirmWithToast,
  formatDuration,
  UiBanner,
  UiButton,
  UiConfirmDialog,
  UiDialog,
  UiEmptyState,
  UiLevel,
  UiPopover,
  UiProgress,
  UiProperties,
  UiProperty,
  UiSecretField,
  UiSelect,
  UiSheet,
  UiSidePanel,
  UiSkeleton,
  UiSpinner,
  UiStatus,
  UiTable,
  UiTag,
  UiTooltip,
} from "../kit/index.js";
import { useTexts } from "../i18n/index.js";
import type { PageId } from "./pages.js";
import { useGalleryTexts } from "./texts.js";

defineProps<{ page: PageId }>();
const { t } = useGalleryTexts();
const { locale } = useTexts();

const DATABASE = "orders-prod";
const RESTORED = "orders-prod-restored";
const EXACT = "2026-12-20 14:32:00 UTC";
const ADMINISTRATORS: ChoiceOption[] = ["Ada", "Grace", "Linus"].map((name) => ({ value: name, label: name }));

const dialog = ref(false);
const wideDialog = ref(false);
/** Two ways to restore, side by side: sentences, which stack on a phone. */
const compared = computed(() => [
  { key: "what", label: t("demo.what") },
  { key: "nextTo", label: t("demo.nextTo") },
  { key: "inPlace", label: t("demo.inPlace") },
]);
const comparison = computed(() => [
  { what: t("demo.restore"), nextTo: t("demo.nextToHint"), inPlace: t("demo.inPlaceHint") },
]);
const confirming = ref(false);
const panel = ref(false);
const sheet = ref(false);
const who = ref<string | undefined>("Ada");
const remaining = computed(() => formatDuration(221_000, locale.value));

function confirmed(): void {
  confirming.value = false;
  confirmWithToast(t("demo.confirmButton"));
}
</script>

<template>
  <div class="demo">
    <div v-if="page === 'tooltip'" class="demo-row">
      <UiTooltip :text="EXACT" mono>
        <UiButton variant="ghost" size="sm">{{ t("demo.lastBackup") }}</UiButton>
      </UiTooltip>
    </div>

    <div v-else-if="page === 'popover'" class="demo-row">
      <UiPopover :label="t('demo.filter')">
        <template #trigger>
          <UiButton size="sm" icon="filter">{{ t("demo.filter") }}</UiButton>
        </template>
        <UiSelect v-model="who" :label="t('demo.who')" :hint="t('demo.filterHint')" :options="ADMINISTRATORS" />
      </UiPopover>
    </div>

    <div v-else-if="page === 'dialog'" class="demo-row">
      <UiDialog v-model:open="dialog" :title="t('demo.dialogTitle')" :description="t('demo.dialogText')">
        <template #trigger>
          <UiButton>{{ t("demo.openDialog") }}</UiButton>
        </template>
        <UiSecretField :label="t('demo.newPassphrase')" autocomplete="new-password" />
        <template #actions>
          <UiButton variant="ghost" @click="dialog = false">{{ t("demo.cancel") }}</UiButton>
          <UiButton variant="primary" @click="dialog = false">{{ t("demo.save") }}</UiButton>
        </template>
      </UiDialog>
      <UiDialog v-model:open="wideDialog" wide :title="t('demo.wideTitle')">
        <template #trigger>
          <UiButton>{{ t("demo.openWide") }}</UiButton>
        </template>
        <UiTable
          stacked
          :caption="t('demo.wideTitle')"
          :columns="compared"
          :rows="comparison"
          :row-key="(row) => row.what"
        />
      </UiDialog>
    </div>

    <div v-else-if="page === 'confirmDialog'" class="demo-row">
      <UiConfirmDialog
        v-model:open="confirming"
        :title="t('demo.confirmTitle')"
        :description="t('demo.confirmText')"
        :name="RESTORED"
        :confirm-label="t('demo.confirmButton')"
        @confirm="confirmed"
      >
        <template #trigger>
          <UiButton variant="danger">{{ t("demo.discard") }}</UiButton>
        </template>
      </UiConfirmDialog>
    </div>

    <div v-else-if="page === 'sidePanel'" class="demo-row">
      <UiButton @click="panel = true">{{ t("demo.openPanel") }}</UiButton>
      <UiSidePanel v-model:open="panel" :title="DATABASE">
        <UiProperties>
          <UiProperty :label="t('demo.state')"
            ><UiStatus>{{ t("demo.stateProtected") }}</UiStatus></UiProperty
          >
          <UiProperty :label="t('demo.schedule')">{{ t("demo.scheduleValue") }}</UiProperty>
          <UiProperty :label="t('demo.retention')">{{ t("demo.retentionValue") }}</UiProperty>
        </UiProperties>
      </UiSidePanel>
    </div>

    <div v-else-if="page === 'sheet'" class="demo-row">
      <UiButton @click="sheet = true">{{ t("demo.openPanel") }}</UiButton>
      <UiSheet v-model:open="sheet" :title="DATABASE" :description="t('demo.sheetDetail')">
        <template #aside>
          <UiStatus>{{ t("demo.stateProtected") }}</UiStatus>
        </template>
        <UiProperties>
          <UiProperty :label="t('demo.schedule')">{{ t("demo.scheduleValue") }}</UiProperty>
          <UiProperty :label="t('demo.retention')">{{ t("demo.retentionValue") }}</UiProperty>
        </UiProperties>
        <template #actions>
          <UiButton variant="primary" icon="restore" @click="sheet = false">{{ t("demo.restore") }}</UiButton>
        </template>
      </UiSheet>
    </div>

    <div v-else-if="page === 'toast'" class="demo-row">
      <UiButton variant="primary" @click="confirmWithToast(t('demo.copied'))">{{ t("demo.showToast") }}</UiButton>
    </div>

    <template v-else-if="page === 'banner'">
      <UiBanner>
        {{ t("demo.historyUnprotected") }}
        <template #action>
          <RouterLink :to="{ name: 'gallery', params: { page: 'section' } }">{{ t("demo.protectHistory") }}</RouterLink>
        </template>
      </UiBanner>
      <UiBanner tone="err">
        {{ t("demo.agentSilent") }}
        <template #action>
          <RouterLink :to="{ name: 'gallery', params: { page: 'properties' } }">{{ t("demo.viewAgent") }}</RouterLink>
        </template>
      </UiBanner>
      <UiBanner tone="info">{{ t("demo.dialogText") }}</UiBanner>
    </template>

    <div v-else-if="page === 'status'" class="demo-row">
      <UiStatus>{{ t("demo.stateProtected") }}</UiStatus>
      <UiStatus tone="info">{{ t("demo.stateCopying") }}</UiStatus>
      <UiStatus tone="warn">{{ t("demo.stateLate") }}</UiStatus>
      <UiStatus tone="err">{{ t("demo.stateFailed") }}</UiStatus>
      <UiStatus tone="none">{{ t("demo.stateUnprotected") }}</UiStatus>
      <UiStatus tone="info" pill>{{ t("demo.stateCopying") }}</UiStatus>
    </div>

    <p v-else-if="page === 'tag'" class="demo-row">
      <span class="mono">{{ RESTORED }}</span>
      <UiTag>{{ t("demo.restored") }}</UiTag>
      <UiTag words>{{ t("demo.tagWords") }}</UiTag>
    </p>

    <UiProgress v-else-if="page === 'progress'" :label="t('demo.uploading')" :value="62" :remaining="remaining" />

    <template v-else-if="page === 'level'">
      <UiLevel :label="t('demo.levelLabel')" :word="t('demo.levelHigh')" :level="3" />
      <UiLevel :label="t('demo.levelLabel')" :word="t('demo.levelMiddle')" :level="2" />
      <UiLevel :label="t('demo.levelLabel')" :word="t('demo.levelLow')" :level="1" />
    </template>

    <div v-else-if="page === 'spinner'" class="demo-row">
      <UiSpinner :label="t('demo.loading')" />
    </div>

    <UiSkeleton v-else-if="page === 'skeleton'" :lines="4" />

    <template v-else-if="page === 'emptyState'">
      <UiEmptyState :text="t('demo.emptyText')">
        <UiButton variant="primary" icon="plus">{{ t("demo.protect") }}</UiButton>
      </UiEmptyState>
      <UiEmptyState :title="t('demo.emptyTitle')" :text="t('demo.emptyText')">
        <UiButton variant="primary" icon="plus">{{ t("demo.protect") }}</UiButton>
      </UiEmptyState>
      <UiEmptyState icon="database" :title="t('demo.emptyTitle')" :text="t('demo.emptyText')">
        <UiButton icon="plus">{{ t("demo.protect") }}</UiButton>
      </UiEmptyState>
    </template>
  </div>
</template>
