<script setup lang="ts">
// "Did you lose something?" (docs/adr/0057): each loss, what repairs it and what then happens, open without signing
// in. Most of them lead to the rescue file; two do not, and the page says so rather than let the person look for it.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { type TableColumn, UiButton, UiTable } from "../kit/index.js";
import { platformName, state } from "../session.js";

const { t } = useTexts();
type Row = Readonly<Record<"what" | "need" | "outcome", MessageKey>>;
const ROWS: Row[] = [
  { what: "lost.device", need: "lost.deviceNeed", outcome: "lost.deviceOutcome" },
  { what: "lost.password", need: "lost.passwordNeed", outcome: "lost.passwordOutcome" },
  { what: "lost.server", need: "lost.serverNeed", outcome: "lost.serverOutcome" },
  { what: "lost.file", need: "lost.fileNeed", outcome: "lost.fileOutcome" },
  { what: "lost.both", need: "lost.bothNeed", outcome: "lost.bothOutcome" },
];
const columns = computed<TableColumn[]>(() => [
  { key: "what", label: t("lost.what") },
  { key: "need", label: t("lost.need") },
  { key: "outcome", label: t("lost.outcome") },
]);
const platform = computed(() => ({ platform: platformName.value }));
</script>

<template>
  <section class="lost" aria-labelledby="lost-title">
    <div class="stack-sm">
      <h1 id="lost-title">{{ t("lost.title") }}</h1>
      <p class="lead">{{ t("lost.lead") }}</p>
    </div>
    <UiTable stacked :caption="t('lost.title')" :columns="columns" :rows="ROWS" :row-key="(row) => row.what">
      <template #cell-what="{ row }">
        <strong>{{ t(row.what) }}</strong>
      </template>
      <template #cell-need="{ row }">{{ t(row.need) }}</template>
      <template #cell-outcome="{ row }">
        <span class="muted">{{ t(row.outcome, platform) }}</span>
      </template>
    </UiTable>
    <div class="actions">
      <UiButton variant="primary" :to="{ name: 'recover' }">{{ t("lost.useFile") }}</UiButton>
      <UiButton v-if="state.session === undefined" variant="ghost" :to="{ name: 'sign-in' }">
        {{ t("lost.back") }}
      </UiButton>
    </div>
  </section>
</template>

<style scoped>
.lost {
  display: flex;
  flex-direction: column;
  gap: 28px;
  max-width: 960px;
  margin: 0 auto;
}

.lost h1 {
  font-size: 28px;
  line-height: 34px;
  letter-spacing: -0.02em;
}
</style>
