<script setup lang="ts">
// The panel of an agent's installation (docs/adr/0027): the steps of every procedure, and, once the agent is
// installed, the way on to protecting the database the person came from, when they came from its page.
import { computed } from "vue";
import { useRoute } from "vue-router";

import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton } from "../../kit/index.js";
import { useProcedurePage } from "./context.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";
import ProcedureTell from "./ProcedureTell.vue";

defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();
const route = useRoute();
const { platform } = useProcedurePage();
/** The database to protect once an agent's installation is finished, when the person came from its page. */
const then = computed(() => (typeof route.query.then === "string" ? route.query.then : undefined));
const finishedText = computed(() =>
  t(then.value === undefined ? "procedure.installed" : "procedure.installedThen", {
    platform: platform.value ?? t("procedure.platform"),
  }),
);
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction />
  <ProcedureTell :procedure="procedure" />
  <ProcedureCard :procedure="procedure" :finished-title="t('procedure.installedTitle')" :finished-text="finishedText">
    <template #finished-actions>
      <UiButton
        v-if="then"
        variant="primary"
        icon="shield"
        :to="then === 'manual' ? { name: 'protect-manual' } : { name: 'protect', params: { ref: then } }"
      >
        {{ t("procedure.next") }}
      </UiButton>
      <UiButton :variant="then ? 'ghost' : 'secondary'" :to="{ name: 'databases' }">{{
        t("procedure.toDatabases")
      }}</UiButton>
    </template>
  </ProcedureCard>
</template>
