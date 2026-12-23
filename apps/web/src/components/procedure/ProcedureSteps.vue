<script setup lang="ts">
// The steps of a procedure (docs/adr/0027), in their frame with how many are behind: each done, under way, next (before
// the procedure is started), waiting for the person, to do, failed or skipped, with a few words on what it waits for;
// and, under the step of manual mode the person applies, its values and files (ProcedureInstructionValues).
import { computed } from "vue";

import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type Step, UiSteps } from "../../kit/index.js";
import { useProcedurePage } from "./context.js";
import { useInstruction } from "./instruction-state.js";
import ProcedureInstructionValues from "./ProcedureInstructionValues.vue";
import { stepKey } from "./words.js";

const props = defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();
const { platform } = useProcedurePage();
const { applying } = useInstruction();

/** The few words of the step the procedure is at, on its line. */
function noteAt(shown: ProcedureView): string | undefined {
  switch (shown.state) {
    case "unconfirmed":
      return shown.detail?.expected === undefined ? t("procedure.noteAgree") : undefined;
    case "awaiting-person":
      return shown.pending?.kind === "apply"
        ? t("procedure.noteOnPlatform", { platform: platform.value ?? t("procedure.platform") })
        : undefined;
    case "blocked":
      return t("procedure.noteBlocked");
    case "interrupted":
      return t("procedure.noteFailed");
    default:
      return undefined;
  }
}

/** Each step the procedure shows, with what it came to. */
const steps = computed<Step[]>(() => {
  const shown = props.procedure;
  const finished = new Map(shown.finished.map((step) => [step.id, step]));
  const at = shown.detail?.step ?? shown.steps.find((step) => !finished.has(step));
  const failed = shown.state === "blocked" || shown.state === "interrupted";
  const waiting = shown.state === "unconfirmed" || shown.state === "awaiting-person";
  return shown.steps.map((step): Step => {
    const done = finished.get(step);
    const label = t(stepKey(shown.kind, step, done?.left === true));
    if (done !== undefined) {
      if (done.skipped !== true) return { label, state: "done" };
      // The original a repoint leaves running is the one step skipped by the person's choice.
      const note = step === "stop-original" ? t("procedure.skippedRunning") : t("procedure.skipped");
      return { label, state: "skipped", note };
    }
    if (step === at && shown.state !== "finished" && shown.state !== "cleaned-up") {
      const note = noteAt(shown);
      // Before the person starts it, the first step is the next one, not one in progress.
      const state = failed ? "failed" : waiting ? "waiting" : shown.state === "ready" ? "next" : "current";
      const key = applying.value?.step === step ? step : undefined;
      return { label, state, ...(note === undefined ? {} : { note }), ...(key === undefined ? {} : { key }) };
    }
    return { label, state: "todo" };
  });
});
</script>

<template>
  <UiSteps :label="t('procedure.steps')" :title="t('procedure.steps')" :steps="steps" data-testid="procedure-steps">
    <template v-if="applying" #[`step-${applying.step}`]>
      <ProcedureInstructionValues />
    </template>
  </UiSteps>
</template>
