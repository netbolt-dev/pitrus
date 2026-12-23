<script setup lang="ts">
// A journey of a few pages, in a line above the title of each: where the person is, what is done, what is left.
// Rule: for a journey of two to five pages that are taken in order once, such as the first visit; the steps of a
// procedure that runs on the server are UiSteps. Patterns: GOV.UK Step by step, Stripe onboarding.
import { useTexts } from "../i18n/index.js";

defineProps<{ label: string; steps: string[]; current: number }>();
const { t } = useTexts();
</script>

<template>
  <nav class="ui-journey" :aria-label="label">
    <div class="ui-journey__bars" aria-hidden="true">
      <span
        v-for="(step, index) in steps"
        :key="step"
        :class="['ui-journey__bar', { 'ui-journey__bar--reached': index <= current }]"
      />
    </div>
    <ol class="ui-journey__steps">
      <li
        v-for="(step, index) in steps"
        :key="step"
        :class="[
          'ui-journey__step',
          index < current ? 'ui-journey__step--done' : index === current ? 'ui-journey__step--current' : '',
        ]"
        :aria-current="index === current ? 'step' : undefined"
      >
        {{ step }}<span v-if="index < current" class="visually-hidden">, {{ t("kit.stepDone") }}</span>
      </li>
    </ol>
  </nav>
</template>

<style>
.ui-journey {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ui-journey__bars,
.ui-journey__steps {
  display: flex;
  gap: 6px;
}

.ui-journey__bar {
  flex: 1;
  height: 3px;
  border-radius: 2px;
  background: var(--line-strong);
}

.ui-journey__bar--reached {
  background: var(--accent);
}

.ui-journey__steps {
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-journey__step {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-journey__step--done {
  color: var(--muted);
}

.ui-journey__step--current {
  color: var(--text);
  font-weight: 500;
}
</style>
