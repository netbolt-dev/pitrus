<script setup lang="ts">
// The page of a procedure (docs/adr/0027), for installing an agent, protecting a database and deactivating it,
// restoring one, discarding a restored database, switching over to one, and updating an agent: the head every procedure
// shares (components/procedure/ProcedureHead.vue), its steps, and beside them the panel of its kind, which says what the
// person does next; below, what a restored database holds; and the dialog of the clean-up. The page reads the
// procedure and reads it again while it runs or waits for its agent (components/procedure/context.ts), and its parts
// share that state, and that of the step of manual mode shown (components/procedure/instruction-state.ts).
import { type Component, computed, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute } from "vue-router";

import { imageVersion } from "../agent-version.js";
import type { ProcedureView } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import CopyBackCheckPanel from "../components/procedure/CopyBackCheckPanel.vue";
import { provideProcedurePage } from "../components/procedure/context.js";
import InstallAgentPanel from "../components/procedure/InstallAgentPanel.vue";
import ProcedureHead from "../components/procedure/ProcedureHead.vue";
import RestorePanel from "../components/procedure/RestorePanel.vue";
import StepsPanel from "../components/procedure/StepsPanel.vue";
import SwitchoverPanel from "../components/procedure/SwitchoverPanel.vue";
import UpdateAgentPanel from "../components/procedure/UpdateAgentPanel.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiCard, UiDialog, UiIcon, UiSkeleton, useNarrow } from "../kit/index.js";
import RestoreSummary from "../components/RestoreSummary.vue";
import ProcedureSteps from "../components/procedure/ProcedureSteps.vue";
import { provideInstruction } from "../components/procedure/instruction-state.js";

const { t } = useTexts();
const route = useRoute();
const id = computed(() => String(route.params.id));
const page = provideProcedurePage(id);
const { procedure, error, busy, cleaning, platform, masterKept, chainKeysAsked, load, cleanUp, stop } = page;
const { applying } = provideInstruction(page);
const phone = useNarrow();
/**
 * On a phone, the gestures that need a computer send the person to one: a switchover, a discard, an agent's update,
 * and a restore that waits for a step applied by hand or for the keys of its backups without a master key Pitrus keeps.
 */
const onComputer = computed(() => {
  const shown = procedure.value;
  if (!phone.value || shown === undefined || ["finished", "cleaned-up"].includes(shown.state)) return false;
  if (["update-agent", "copy-back-check", "copy-back", "repoint", "discard"].includes(shown.kind)) return true;
  return shown.kind === "restore" && (applying.value !== undefined || (chainKeysAsked.value && !masterKept.value));
});
/** What the clean-up says it does: a restore names its original and its backups, an agent's update its former version. */
const cleanUpWords = computed(() => {
  const shown = procedure.value;
  const values = {
    platform: platform.value ?? t("procedure.platform"),
    database: shown?.subject.database ?? shown?.restored?.databaseName ?? "",
    version: imageVersion(shown?.versions?.from ?? ""),
  };
  if (shown?.kind === "update-agent" && shown.state !== "ready") {
    return {
      title: t("procedure.goBack", values),
      intro: t("procedure.goBackIntro", values),
      confirm: t("procedure.goBackConfirm"),
    };
  }
  const intro = shown?.kind === "restore" ? "procedure.cleanUpIntroRestore" : "procedure.cleanUpIntro";
  return { title: t("procedure.cleanUpTitle"), intro: t(intro, values), confirm: t("procedure.cleanUpConfirm") };
});

/** The panel of each kind of procedure. */
const PANELS = {
  "install-agent": InstallAgentPanel,
  "update-agent": UpdateAgentPanel,
  activate: StepsPanel,
  deactivate: StepsPanel,
  restore: RestorePanel,
  discard: StepsPanel,
  "copy-back-check": CopyBackCheckPanel,
  "copy-back": SwitchoverPanel,
  repoint: SwitchoverPanel,
} as const satisfies Record<ProcedureView["kind"], Component>;

onMounted(load);
watch(id, load);
onBeforeUnmount(stop);
</script>

<template>
  <UiSkeleton v-if="procedure === undefined && error === undefined" :lines="4" />
  <ErrorMessage v-else-if="procedure === undefined" :code="error" />
  <template v-else>
    <ProcedureHead :procedure="procedure" />
    <div class="procedure-grid">
      <!-- On a phone, a finished gesture shows what it gave, not its steps. -->
      <ProcedureSteps v-if="!(phone && procedure.state === 'finished')" :procedure="procedure" />
      <div class="procedure-grid__panel">
        <UiCard
          v-if="onComputer"
          :title="t('procedure.onComputerTitle')"
          :description="t('procedure.onComputer')"
          data-testid="on-computer"
        />
        <component :is="PANELS[procedure.kind]" v-else :procedure="procedure" />
      </div>
    </div>
    <p v-if="procedure.kind === 'restore' && procedure.state !== 'finished'" class="procedure-original">
      <UiIcon name="shield" :size="14" />{{ t("procedure.originalUntouched") }}
    </p>
    <RestoreSummary
      v-if="procedure.kind === 'restore' && procedure.state === 'finished' && procedure.restored"
      :restored="procedure.restored"
      :platform="platform ?? t('procedure.platform')"
      :phone="phone"
    />

    <UiDialog v-model:open="cleaning" :title="cleanUpWords.title" :description="cleanUpWords.intro">
      <ErrorMessage :code="error" />
      <template #actions>
        <UiButton variant="ghost" :disabled="busy" @click="cleaning = false">{{ t("kit.cancel") }}</UiButton>
        <UiButton variant="primary" :loading="busy" @click="cleanUp">{{ cleanUpWords.confirm }}</UiButton>
      </template>
    </UiDialog>
  </template>
</template>

<style scoped>
.procedure-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 420px;
  gap: 24px;
  align-items: start;
}

.procedure-grid__panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.procedure-original {
  display: none;
}

@media (width < 1100px) {
  .procedure-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .procedure-grid__panel {
    order: -1;
  }
}
@media (width <= 760px) {
  .procedure-original {
    display: flex;
    gap: 10px;
    padding-top: 16px;
    border-top: 1px solid var(--line);
    font-size: 13px;
    color: var(--muted);
  }

  .procedure-original :deep(.ui-icon) {
    flex: none;
    margin-top: 3px;
  }
}
</style>
