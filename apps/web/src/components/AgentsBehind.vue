<script setup lang="ts">
// Tells how many agents run an earlier version than the one this Pitrus installs (docs/adr/0059), with a link to where
// each is updated: on the overview, and on the page of the version of Pitrus. Nothing while none is behind.
import { computed } from "vue";

import type { AgentSummary } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { UiBanner, UiIcon } from "../kit/index.js";

const props = defineProps<{ agents: readonly AgentSummary[] }>();
const { t } = useTexts();

const count = computed(() => props.agents.filter((agent) => agent.updateTo !== null && agent.updating === null).length);
</script>

<template>
  <UiBanner v-if="count > 0" tone="info" data-testid="agents-behind">
    {{ count === 1 ? t("update.agentsBehindOne") : t("update.agentsBehind", { count }) }}
    <template #action>
      <RouterLink :to="{ name: 'agents' }" class="agents-behind__link">
        {{ t("update.agentsAction") }}<UiIcon name="chevronRight" :size="14" />
      </RouterLink>
    </template>
  </UiBanner>
</template>

<style scoped>
.agents-behind__link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
</style>
