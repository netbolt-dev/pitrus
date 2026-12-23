<script setup lang="ts">
// The panel of the procedures made of their steps alone (docs/adr/0027): protecting a database, deactivating it, and
// discarding a restored database. The key a run asks for, the step of manual mode to apply or the facts to tell, and
// the card of its state, which says what a finished one did.
import { computed } from "vue";

import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";
import ProcedureTell from "./ProcedureTell.vue";

const props = defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();

const finished = computed(() => {
  const database = props.procedure.subject.database ?? "";
  switch (props.procedure.kind) {
    case "activate":
      return { title: t("procedure.activatedTitle", { database }), text: t("procedure.activated") };
    case "deactivate":
      return { title: t("procedure.deactivatedTitle", { database }), text: t("procedure.deactivated") };
    default:
      return { title: t("procedure.discardedTitle"), text: t("procedure.discardDone") };
  }
});
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction />
  <ProcedureTell :procedure="procedure" />
  <ProcedureCard :procedure="procedure" :finished-title="finished.title" :finished-text="finished.text" />
</template>
