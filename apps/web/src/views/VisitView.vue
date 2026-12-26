<script setup lang="ts">
// A visit cut short (docs/adr/0057): what is saved, what is missing before the first backup, and the way on.
import { computed } from "vue";

import VisitPage from "../components/visit/VisitPage.vue";
import { missingStep } from "../first-visit.js";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { UiButton, UiIcon } from "../kit/index.js";
import { platformName, state } from "../session.js";

const { t, locale } = useTexts();
type LaterStep = "storage" | "platform" | "rescue-file";
const LATER: readonly LaterStep[] = ["storage", "platform", "rescue-file"];
const GO_ON = {
  storage: ["visit.resume.goOnStorage", "visit-storage"],
  platform: ["visit.resume.goOnPlatform", "visit-platform"],
  "rescue-file": ["visit.resume.goOnRescueFile", "visit-rescue-file"],
} as const satisfies Record<LaterStep, readonly [MessageKey, string]>;

/** The step the visit stopped at; the router shows this page only while one is missing. */
const missing = computed<LaterStep>(() => {
  const step = state.installation === undefined ? undefined : missingStep(state.installation);
  return LATER.find((later) => later === step) ?? "storage";
});
const current = computed(() => LATER.indexOf(missing.value) + 2);
const nameOf = (step: LaterStep): string =>
  step === "platform" ? platformName.value : t(step === "storage" ? "visit.steps.storage" : "visit.steps.rescueFile");

const saved = computed(() => {
  const ways = state.installation?.waysIn;
  const account =
    ways === undefined || ways.passkeys > 0
      ? t("visit.resume.accountPasskey")
      : ways.totp
        ? t("visit.resume.accountTotp")
        : t("visit.resume.accountPassword");
  return [
    { name: t("visit.steps.account"), text: account },
    { name: t("visit.steps.storage"), text: t("visit.resume.storageText") },
    { name: platformName.value, text: t("visit.resume.platformText") },
  ].slice(0, current.value - 1);
});
/** The steps left, in a sentence. */
const left = computed(() =>
  t("visit.resume.missingText", {
    steps: new Intl.ListFormat(locale.value, { type: "conjunction" }).format(
      LATER.slice(LATER.indexOf(missing.value)).map(nameOf),
    ),
  }),
);
const facts = computed(() => [
  { title: t("visit.whyScreen"), text: t("visit.resume.whyText") },
  { title: t("visit.resume.kept"), text: t("visit.resume.keptText") },
  { title: t("visit.resume.meanwhile"), text: t("visit.resume.meanwhileText") },
]);
</script>

<template>
  <VisitPage :current="current" :title="t('visit.resume.title')" :lead="t('visit.resume.lead')" :facts="facts">
    <div class="part">
      <h2 class="part__title">{{ t("visit.resume.saved") }}</h2>
      <ul class="saved">
        <li v-for="step in saved" :key="step.name" class="saved__step">
          <UiIcon name="check" :size="18" class="saved__tick" />
          <span class="saved__words">
            <strong>{{ step.name }}</strong>
            <span class="muted">{{ step.text }}</span>
          </span>
        </li>
      </ul>
    </div>
    <div class="part">
      <h2 class="part__title">{{ t("visit.resume.missing") }}</h2>
      <p class="muted">{{ left }}</p>
    </div>
    <div class="actions">
      <UiButton variant="primary" :to="{ name: GO_ON[missing][1] }">
        {{ t(GO_ON[missing][0], { platform: platformName }) }}
      </UiButton>
      <UiButton v-if="missing === 'platform'" variant="ghost" :to="{ name: 'visit-storage' }">
        {{ t("visit.resume.reviewStorage") }}
      </UiButton>
      <UiButton v-else-if="missing === 'rescue-file'" variant="ghost" :to="{ name: 'visit-platform' }">
        {{ t("visit.resume.reviewPlatform", { platform: platformName }) }}
      </UiButton>
    </div>
  </VisitPage>
</template>

<style scoped>
.part {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.part__title {
  font-size: 17px;
  line-height: 25px;
}

.saved {
  margin: 0;
  padding: 0;
  list-style: none;
}

.saved__step {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
}

.saved__tick {
  flex: none;
  margin-top: 2px;
  color: var(--ok);
}

.saved__words {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
</style>
