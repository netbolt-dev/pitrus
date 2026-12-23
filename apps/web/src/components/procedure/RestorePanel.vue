<script setup lang="ts">
// The panel of a restore (docs/adr/0033): the steps of every procedure; in manual mode, the logs of the summary task
// of the job that opens the restored database, which the person copies from the platform; and, once finished, the
// card of the restored database, with its switchovers. What it holds is below the steps (RestoreSummary). The keys of
// its backups, which it needs until its data is read, are asked for with the error of the page.
import { computed } from "vue";

import type { ProcedureView } from "../../api.js";
import type { InstructionLogs } from "./instruction.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";
import ProcedureTell from "./ProcedureTell.vue";
import RestoredCard from "./RestoredCard.vue";

const props = defineProps<{ procedure: ProcedureView }>();

/** When the shown step opens a restored database: its job's summary task prints what the database holds. */
const logs = computed<InstructionLogs | undefined>(() => {
  const pending = props.procedure.pending;
  return props.procedure.state === "awaiting-person" && pending?.kind === "apply" && pending.step === "open"
    ? { label: "instruction.summaryLogs", hint: "instruction.summaryLogsHint", testid: "summary-logs" }
    : undefined;
});
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction :logs="logs" />
  <ProcedureTell :procedure="procedure" />
  <RestoredCard v-if="procedure.state === 'finished' && procedure.restored" :restored="procedure.restored" />
  <ProcedureCard v-else :procedure="procedure" />
</template>
