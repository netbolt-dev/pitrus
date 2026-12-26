<script setup lang="ts">
// The card of the step of manual mode a procedure waits for the person to apply on the platform (docs/adr/0027): where
// they act, what to do in a few words, then the whole instruction in the platform's own words, always shown; what the
// platform gave a database the step created, the logs of a task when the panel asks for them (`logs`), what a check
// gave; and the report that the step is done. Its values and files are under the step (ProcedureInstructionValues).
import { computed, ref } from "vue";

import { imageVersion } from "../../agent-version.js";
import { api, type ManualReport } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import {
  type RadioOption,
  UiBanner,
  UiButton,
  UiCard,
  UiCheckbox,
  UiIcon,
  UiRadioGroup,
  UiTextField,
} from "../../kit/index.js";
import { errorCode } from "../../passkeys.js";
import { useProcedurePage } from "./context.js";
import { factHintKey, factKey, factsTyped, type InstructionLogs } from "./instruction.js";
import { useInstruction } from "./instruction-state.js";
import { undoKey } from "./words.js";

const props = defineProps<{ logs?: InstructionLogs | undefined }>();
const { t } = useTexts();
const { id, procedure, error, busy, agreedStep, cleanable, cleaning, platform, load, run } = useProcedurePage();
const { applying, text, title, hasSecrets, forget } = useInstruction();

/** The button that gives the procedure up: none on the way back to an agent's former version, which only goes on. */
const undo = computed(() => {
  const shown = procedure.value;
  if (shown === undefined || !cleanable.value || shown.goingBack) return undefined;
  return t(undoKey(shown), { version: imageVersion(shown.versions?.from ?? "") });
});

/** The answer to the check of a step, which the person gives: none until they choose, so that no click declares it. */
const checkAnswer = ref<"" | "yes" | "no" | "failed">("");
/** In manual mode, the note tasks of a check the person saw exit with 1. */
const raisedNotes = ref<string[]>([]);
/** In manual mode, what the person reads on the platform of a database it created, or that a step asks for. */
const facts = ref<Record<string, string>>({});
/** In manual mode, the logs of a task the panel asks for, which the person copies from the platform. */
const summaryLogs = ref("");

/** The facts the shown step asks for: those of a database the step creates, or those a step lacks. */
const asked = computed(() => applying.value?.asks ?? []);
const factsGiven = computed(() => asked.value.every((name) => (facts.value[name] ?? "").trim() !== ""));
const kicker = computed(() => t("instruction.onPlatform", { platform: platform.value ?? t("procedure.platform") }));
const checkOptions = computed<RadioOption<"yes" | "no" | "failed">[]>(() => [
  { value: "yes", label: t("instruction.checkYes") },
  { value: "no", label: t("instruction.checkNo") },
  { value: "failed", label: t("instruction.failed") },
]);

function factLabel(name: string): string {
  return t(factKey(name));
}
function factHint(name: string): string | undefined {
  const key = factHintKey(name);
  return key === undefined ? undefined : t(key);
}

async function report(): Promise<void> {
  const shown = applying.value;
  if (shown === undefined || (shown.check !== undefined && checkAnswer.value === "") || !factsGiven.value) {
    return;
  }
  const outcome = factsTyped(asked.value, facts.value);
  const summary = props.logs !== undefined && summaryLogs.value.trim() !== "" ? { summary: summaryLogs.value } : {};
  const answer: ManualReport =
    shown.check === undefined
      ? { outcome, ...summary }
      : checkAnswer.value === "failed"
        ? { outcome, failed: true }
        : {
            outcome,
            answer: checkAnswer.value === "yes",
            ...(raisedNotes.value.length === 0 ? {} : { notes: [...raisedNotes.value] }),
          };
  busy.value = true;
  error.value = undefined;
  try {
    await api.reportStep(id.value, shown.step, answer);
    forget();
    checkAnswer.value = "";
    raisedNotes.value = [];
    facts.value = {};
    summaryLogs.value = "";
  } catch (failure) {
    error.value = errorCode(failure);
    if (error.value === "procedure_not_waiting") {
      // The step is no longer held for this session: read the procedure again, which offers to resume it.
      forget();
      await load();
    }
    busy.value = false;
    return;
  }
  busy.value = false;
  await run(agreedStep.value === shown.step);
}
</script>

<template>
  <UiCard
    v-if="applying"
    :kicker="kicker"
    tone="warn"
    :title="title"
    data-testid="instruction"
    :data-step="applying.step"
  >
    <p>{{ text }}</p>
    <UiBanner v-if="applying.resumed" tone="info">{{ t("instruction.resumed") }}</UiBanner>
    <p v-if="hasSecrets" class="subtle small procedure-secret">
      <UiIcon name="lock" :size="12" />{{ t("instruction.secret") }}
    </p>
    <UiTextField
      v-for="name in applying.asks"
      :key="name"
      :model-value="facts[name] ?? ''"
      :label="factLabel(name)"
      :hint="factHint(name)"
      :multiline="name === 'dataVolumes'"
      :rows="2"
      mono
      :data-testid="`ask-${name}`"
      @update:model-value="(value: string | undefined) => (facts = { ...facts, [name]: value ?? '' })"
    />
    <UiTextField
      v-if="logs"
      v-model="summaryLogs"
      :label="t(logs.label)"
      :hint="t(logs.hint)"
      multiline
      :rows="6"
      mono
      :data-testid="logs.testid"
    />
    <UiRadioGroup
      v-if="applying.check"
      v-model="checkAnswer"
      :label="t('instruction.checkQuestion')"
      :options="checkOptions"
    />
    <UiCheckbox
      v-for="task in applying.check?.notes ?? []"
      :key="task"
      :label="t('instruction.noteRaised', { task })"
      :model-value="raisedNotes.includes(task)"
      @update:model-value="
        (raised: boolean) =>
          (raisedNotes = raised ? [...raisedNotes, task] : raisedNotes.filter((item) => item !== task))
      "
    />
    <template #actions>
      <UiButton
        variant="primary"
        icon="check"
        :loading="busy"
        :disabled="(applying.check !== undefined && checkAnswer === '') || !factsGiven"
        data-testid="instruction-done"
        @click="report"
      >
        {{ t("instruction.done") }}
      </UiButton>
      <UiButton v-if="undo" variant="ghost" :disabled="busy" @click="cleaning = true">{{ undo }}</UiButton>
    </template>
  </UiCard>
</template>

<style scoped>
.procedure-secret {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
