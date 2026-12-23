<script setup lang="ts">
// The page of a server that refused to start (docs/adr/0038): why, and what to change in the settings of its service.
// Every page leads here while the server refuses; the server answers nothing else. The address served shows only for
// an origin over HTTP or at an IP address, as the status gives it, reduced to its scheme, host and port: the value of
// a setting refused for another reason is never repeated.
import { computed } from "vue";

import { type MessageKey, useTexts } from "../i18n/index.js";
import { UiCopyValue, UiIcon, UiText } from "../kit/index.js";
import { state } from "../session.js";

const { t } = useTexts();
const refusal = computed(() => state.status?.refused);
const ofTheOrigin = computed(() => refusal.value !== undefined && refusal.value.problem !== "invalid");
const ORIGIN_STEPS: MessageKey[] = [
  "refused.originStep1",
  "refused.originStep2",
  "refused.originStep3",
  "refused.redeploy",
];
const SETTING_STEPS: MessageKey[] = ["refused.settingStep1", "refused.settingStep2", "refused.redeploy"];
/** A name and an example, the same in every language. */
const ORIGIN_VARIABLE = "PITRUS_ORIGIN";
const ORIGIN_EXAMPLE = "https://pitrus.example.com";
const steps = computed(() => (ofTheOrigin.value ? ORIGIN_STEPS : SETTING_STEPS));
</script>

<template>
  <section v-if="refusal" class="stack refused" data-testid="refused" :data-problem="refusal.problem">
    <span class="refused__icon" aria-hidden="true"><UiIcon name="x" :size="14" /></span>
    <div class="stack-sm">
      <h1>{{ t("refused.title") }}</h1>
      <p class="lead">
        <template v-if="refusal.problem === 'origin_http'">{{ t("refused.originHttp") }}</template>
        <template v-else-if="refusal.problem === 'origin_ip'">{{ t("refused.originIp") }}</template>
        <template v-else-if="refusal.problem === 'origin_missing'">{{ t("refused.originMissing") }}</template>
        <template v-else-if="refusal.problem === 'origin_invalid'">{{ t("refused.originInvalid") }}</template>
        <template v-else-if="refusal.setting">{{ t("refused.invalid", { setting: refusal.setting }) }}</template>
        <template v-else>{{ t("refused.invalidUnnamed") }}</template>
      </p>
    </div>
    <div v-if="refusal.origin" class="stack-sm">
      <span class="ui-field__label" aria-hidden="true">{{ t("refused.servedAt") }}</span>
      <UiCopyValue :label="t('refused.servedAt')" :value="refusal.origin" data-testid="refused-origin" />
    </div>
    <div class="refused__todo stack-sm">
      <h2 class="refused__todo-title">{{ t("refused.todo") }}</h2>
      <ol class="refused__steps">
        <li v-for="(step, index) in steps" :key="step">
          <span class="refused__number" aria-hidden="true">{{ index + 1 }}</span>
          <UiText v-if="step === 'refused.originStep3'" :text="step">
            <template #setting
              ><code>{{ ORIGIN_VARIABLE }}</code></template
            >
            <template #example
              ><code>{{ ORIGIN_EXAMPLE }}</code></template
            >
          </UiText>
          <span v-else>{{ t(step) }}</span>
        </li>
      </ol>
      <p v-if="ofTheOrigin" class="refused__keep small muted">
        <UiIcon name="alert" :size="14" class="refused__keep-icon" />
        {{ t("refused.keepAddress") }}
      </p>
    </div>
    <p class="small subtle">{{ t("refused.leavesPlace") }}</p>
  </section>
</template>

<style scoped>
.refused__icon {
  display: grid;
  width: 40px;
  height: 40px;
  place-items: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--err) 14%, transparent);
  color: var(--err);
}

.refused__todo {
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
}

.refused__todo-title {
  font-size: 14px;
}

.refused__steps {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
  font-size: 13px;
  line-height: 20px;
}

.refused__steps li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.refused__number {
  display: grid;
  flex: none;
  width: 22px;
  height: 22px;
  place-items: center;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 11px;
}

.refused__keep {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.refused__keep-icon {
  flex: none;
  color: var(--warn);
}
</style>
