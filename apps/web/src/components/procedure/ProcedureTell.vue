<script setup lang="ts">
// The facts of a database a procedure waits for the person to read on the platform (docs/adr/0027), which no earlier
// step gave: the person types them, and the procedure runs on.
import { computed, ref } from "vue";

import { api, type ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton, UiCard, UiTextField } from "../../kit/index.js";
import { errorCode } from "../../passkeys.js";
import { useProcedurePage } from "./context.js";
import { factHintKey, factKey, factsTyped } from "./instruction.js";

const props = defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();
const { id, error, busy, platform, run } = useProcedurePage();

/** What the person reads on the platform of the database. */
const facts = ref<Record<string, string>>({});

/** The facts of a database the procedure waits for the person to read on the platform. */
const telling = computed(() => {
  const pending = props.procedure.pending;
  return props.procedure.state === "awaiting-person" && pending?.kind === "tell" ? pending : undefined;
});
const asked = computed(() => telling.value?.facts ?? []);
const factsGiven = computed(() => asked.value.every((name) => (facts.value[name] ?? "").trim() !== ""));

function factLabel(name: string): string {
  return t(factKey(name));
}
function factHint(name: string): string | undefined {
  const key = factHintKey(name);
  return key === undefined ? undefined : t(key);
}

async function tell(): Promise<void> {
  const shown = telling.value;
  if (shown === undefined || !factsGiven.value) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    await api.reportStep(id.value, shown.step, factsTyped(asked.value, facts.value));
    facts.value = {};
  } catch (failure) {
    error.value = errorCode(failure);
    busy.value = false;
    return;
  }
  busy.value = false;
  await run(false);
}
</script>

<template>
  <form v-if="telling" @submit.prevent="tell">
    <UiCard
      :kicker="t('instruction.onPlatform', { platform: platform ?? t('procedure.platform') })"
      tone="warn"
      :title="t('instruction.tellTitle')"
      :description="t('instruction.tellIntro')"
      data-testid="tell"
    >
      <UiTextField
        v-for="name in telling.facts"
        :key="name"
        :model-value="facts[name] ?? ''"
        :label="factLabel(name)"
        :hint="factHint(name)"
        :multiline="name === 'dataVolumes'"
        :rows="2"
        mono
        :data-testid="`tell-${name}`"
        @update:model-value="(value: string | undefined) => (facts = { ...facts, [name]: value ?? '' })"
      />
      <template #actions>
        <UiButton type="submit" variant="primary" :loading="busy" :disabled="!factsGiven">
          {{ t("instruction.tellDone") }}
        </UiButton>
      </template>
    </UiCard>
  </form>
</template>
