<script setup lang="ts">
// Asks before an agent is updated (docs/adr/0059): both versions, what stops meanwhile, and what the last round of the
// monitoring found that makes another moment better. It warns and never refuses: an agent that no longer gives any news
// may be the very one an update repairs. The procedure's page then runs it.
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { imageVersion } from "../agent-version.js";
import { type AgentSummary, api, type DatabaseSummary, type ErrorCode, type Monitoring } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { withKeys } from "../keys/handover.js";
import { lightConfirmation } from "../keys/unlock.js";
import { type BulletGroup, UiBulletList, UiButton, UiDialog } from "../kit/index.js";
import { errorCode } from "../passkeys.js";
import { startOnArrival } from "../procedures/planned.js";
import { platformName } from "../session.js";
import ErrorMessage from "./ErrorMessage.vue";
import { watchedDatabases } from "./overview.js";

const props = defineProps<{ databases: readonly DatabaseSummary[] }>();
/** The agent to update: the dialog is open while there is one. */
const agent = defineModel<AgentSummary | undefined>();
const { t, server } = useTexts();
const router = useRouter();
const busy = ref(false);
const error = ref<ErrorCode>();
const monitoring = ref<Monitoring>();

watch(agent, async (asked) => {
  if (asked === undefined) return;
  error.value = undefined;
  // Without it, the dialog says what an update does, and warns of nothing.
  monitoring.value = await api.monitoring().catch(() => undefined);
});

const versions = computed(() => ({
  from: imageVersion(agent.value?.image ?? ""),
  to: imageVersion(agent.value?.updateTo ?? ""),
}));

const warnings = computed(() => {
  const found = monitoring.value;
  const id = agent.value?.id;
  if (found === undefined || id === undefined) return [];
  const own = watchedDatabases(found, props.databases).filter(
    (entry) => entry.agent.agent === id && !entry.database.released,
  );
  const namesOf = (entries: typeof own) => entries.map((entry) => entry.label).join(", ");
  const retained = own.filter((entry) => entry.database.warnings.includes("log-retained"));
  const first = own.filter((entry) => entry.database.latestFullBackup === null);
  return [
    ...(found.agents.some((known) => known.agent === id && known.silent)
      ? [t("agents.updateSilent", { platform: platformName.value })]
      : []),
    ...(retained.length > 0 ? [t("agents.updateLogRetained", { names: namesOf(retained) })] : []),
    ...(first.length > 0 ? [t("agents.updateFirstBackup", { names: namesOf(first) })] : []),
  ];
});
const groups = computed<BulletGroup[]>(() => [
  ...(warnings.value.length > 0 ? [{ tone: "warn" as const, items: warnings.value.map((text) => ({ text })) }] : []),
  {
    title: t("agents.updateEffects"),
    items: [
      { text: t("agents.updateEffectDatabases"), tone: "ok" },
      { text: t("agents.updateEffectLog"), tone: "warn" },
      { text: t("agents.updateEffectBackup"), tone: "warn" },
      { text: t("agents.updateEffectBack"), tone: "none" },
    ],
  },
]);

async function update(): Promise<void> {
  const asked = agent.value;
  if (asked === undefined) return;
  busy.value = true;
  error.value = undefined;
  try {
    const { procedureId } = await withKeys((token) => api.updateAgent(asked.id, token), {
      confirmation: await lightConfirmation(),
    });
    startOnArrival(procedureId);
    agent.value = undefined;
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog
    :open="agent !== undefined"
    :title="t('agents.updateTitle', { server: server(agent?.serverName ?? null) })"
    :description="t('agents.updateIntro', versions)"
    @update:open="(value) => (agent = value ? agent : undefined)"
  >
    <div class="stack-sm" data-testid="agent-update-dialog">
      <UiBulletList :groups="groups" />
      <ErrorMessage :code="error" />
    </div>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="agent = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton variant="primary" :loading="busy" data-testid="agent-update-confirm" @click="update">
        {{ t("agents.updateConfirm") }}
      </UiButton>
    </template>
  </UiDialog>
</template>
