<script setup lang="ts">
// The panel of an agent's update (docs/adr/0059): the steps of every procedure, and a wait of its own, for the new
// version to take up every database. Going back to the former version is there from the start; past five minutes, the
// panel puts it forward, and never does it by itself.
import { computed } from "vue";

import { imageVersion } from "../../agent-version.js";
import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton, UiCard } from "../../kit/index.js";
import { useProcedurePage } from "./context.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";

const props = defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();
const { platform, busy, cleaning, error, run } = useProcedurePage();

/** Past this, the agent takes longer than it should: it writes its state every minute. */
const LATE_AFTER = 5 * 60_000;

const back = computed(() => props.procedure.goingBack);
const values = computed(() => ({
  platform: platform.value ?? t("procedure.platform"),
  version: imageVersion(props.procedure.versions?.from ?? ""),
}));
const updated = computed(() => ({ version: imageVersion(props.procedure.versions?.to ?? "") }));
/** Read again with the procedure, which the page reads every 15 seconds while it waits. */
const late = computed(() => Date.now() - Date.parse(props.procedure.updatedAt) > LATE_AFTER);
const waiting = computed(() => {
  if (late.value) {
    return {
      title: t("procedure.lateTitle"),
      text: t(back.value ? "procedure.lateFormer" : "procedure.lateNew", values.value),
    };
  }
  return back.value
    ? { title: t("procedure.waitingFormerTitle"), text: t("procedure.waitingFormer") }
    : { title: t("procedure.waitingNewTitle"), text: t("procedure.waitingNew") };
});
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction />
  <UiCard
    v-if="procedure.state === 'waiting'"
    mark="running"
    :title="waiting.title"
    :description="waiting.text"
    data-testid="agent-waiting"
  >
    <template v-if="!back || error" #actions>
      <!-- The page looks again by itself, until a key it lacks stops it. -->
      <UiButton v-if="error" variant="secondary" :loading="busy" data-testid="procedure-run" @click="run(false)">
        {{ t("procedure.resume") }}
      </UiButton>
      <UiButton
        v-if="!back"
        :variant="late ? 'primary' : 'ghost'"
        :disabled="busy"
        data-testid="go-back"
        @click="cleaning = true"
      >
        {{ t("procedure.goBack", values) }}
      </UiButton>
    </template>
  </UiCard>
  <ProcedureCard
    v-else
    :procedure="procedure"
    :finished-title="t('procedure.updatedTitle', updated)"
    :finished-text="t('procedure.updated')"
  >
    <template #finished-actions>
      <UiButton :to="{ name: 'agents' }">{{ t("procedure.toAgents") }}</UiButton>
    </template>
  </ProcedureCard>
</template>
