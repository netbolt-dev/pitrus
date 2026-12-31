<script setup lang="ts">
// What the overview says of the protection of the history, as banners under its title (docs/adr/0035): an old chain
// left open that stops the deletions, a deletion run that stopped, the bucket's rules that need attention, with the
// databases they do not keep as set, and a check of the key that failed, each with the way to the settings of the protection. The history left unprotected has its
// banner on every page, in the frame. Nothing when all is well.
import { computed, onMounted, ref } from "vue";

import { api, type Retention } from "../api.js";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { UiBanner, UiIcon } from "../kit/index.js";
import { folderNames } from "./retention.js";

const { t, dateTime } = useTexts();
const retention = ref<Retention>();

const notices = computed(() => {
  const value = retention.value;
  if (value === undefined) return [];
  const shown: { id: string; tone: "warn" | "err"; key: MessageKey; values?: Record<string, string> }[] = [];
  if (value.failure === "refused") shown.push({ id: "failure", tone: "err", key: "retention.failureRefused" });
  if (value.failure === "storage") shown.push({ id: "failure", tone: "err", key: "retention.failureStorage" });
  for (const block of value.blocked) {
    shown.push({
      id: `blocked/${block.agent}/${block.database}`,
      tone: "warn",
      key: "retention.blocked",
      values: { database: block.database },
    });
  }
  const problems = value.problems ?? [];
  const nameOf = folderNames(value);
  // A database with a kept duration of its own is named: what was promised of it does not hold (docs/adr/0063).
  const names = problems.flatMap((problem) => ("folder" in problem ? [nameOf(problem.folder)] : []));
  if (problems.length > names.length) shown.push({ id: "problems", tone: "warn", key: "retention.problemsNotice" });
  if (names.length > 0) {
    shown.push({
      id: "own-problems",
      tone: "warn",
      key: "retention.ownProblemsNotice",
      values: { databases: [...new Set(names)].join(", ") },
    });
  }
  if (value.inspection?.failed) {
    shown.push({
      id: "inspection",
      tone: "warn",
      key: "retention.checkFailedNotice",
      values: { date: dateTime(value.inspection.checkedAt) },
    });
  }
  return shown;
});

onMounted(async () => {
  retention.value = await api.retention().catch(() => undefined);
});
</script>

<template>
  <UiBanner v-for="notice in notices" :key="notice.id" :tone="notice.tone" data-testid="retention-notice">
    {{ t(notice.key, notice.values) }}
    <template #action>
      <RouterLink :to="{ name: 'settings', hash: '#retention' }" class="retention-link">
        {{ t("retention.settingsAction") }}<UiIcon name="chevronRight" :size="14" />
      </RouterLink>
    </template>
  </UiBanner>
</template>

<style scoped>
.retention-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text);
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}
</style>
