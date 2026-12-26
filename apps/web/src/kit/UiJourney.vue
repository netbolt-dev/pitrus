<script setup lang="ts">
// A journey of a few pages, above the title of each: where the person is, what is done, what is left. Each page has its
// number, its name and, when it matters, a word of it ("optional"). On a phone, the bars and the page in a line.
// Rule: for a journey of two to five pages that are taken in order once, such as the first visit; the steps of a
// procedure that runs on the server are UiSteps. `current` past the last page: all are done.
// Patterns: GOV.UK Step by step, Stripe onboarding.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import type { JourneyStep } from "./types.js";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ label: string; steps: JourneyStep[]; current: number }>();
const { t } = useTexts();
const here = computed(() => props.steps[props.current]);
</script>

<template>
  <nav class="ui-journey" :aria-label="label">
    <div class="ui-journey__short" aria-hidden="true">
      <div class="ui-journey__bars">
        <span
          v-for="(step, index) in steps"
          :key="step.label"
          :class="['ui-journey__bar', { 'ui-journey__bar--reached': index <= current }]"
        />
      </div>
      <p v-if="here" class="ui-journey__where">
        {{ t("kit.stepOf", { step: current + 1, total: steps.length }) }} · {{ here.label }}
      </p>
    </div>
    <ol class="ui-journey__steps">
      <li
        v-for="(step, index) in steps"
        :key="step.label"
        :class="[
          'ui-journey__step',
          index < current ? 'ui-journey__step--done' : index === current ? 'ui-journey__step--current' : '',
        ]"
        :aria-current="index === current ? 'step' : undefined"
      >
        <span class="ui-journey__number" aria-hidden="true">
          <UiIcon v-if="index < current" name="check" :size="14" />
          <template v-else>{{ index + 1 }}</template>
        </span>
        <span class="ui-journey__words">
          <span class="ui-journey__name"
            >{{ step.label }}<span v-if="index < current" class="visually-hidden">, {{ t("kit.stepDone") }}</span></span
          >
          <span v-if="step.note" class="ui-journey__note">{{ step.note }}</span>
        </span>
      </li>
    </ol>
  </nav>
</template>

<style>
.ui-journey__short {
  display: none;
}

.ui-journey__steps {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 28px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-journey__step {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  color: var(--muted);
}

.ui-journey__number {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.ui-journey__step--done .ui-journey__number {
  border-color: var(--text);
  background: var(--text);
  color: var(--bg);
}

.ui-journey__step--current .ui-journey__number {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}

.ui-journey__words {
  display: flex;
  flex-direction: column;
}

.ui-journey__name {
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
}

.ui-journey__note {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-journey__step--done .ui-journey__name,
.ui-journey__step--current .ui-journey__name {
  color: var(--text);
}

.ui-journey__step--current .ui-journey__name {
  font-weight: 600;
}

@media (width <= 760px) {
  .ui-journey__short {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .ui-journey__bars {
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

  .ui-journey__where {
    font-size: 13px;
    line-height: 18px;
    color: var(--muted);
  }

  /* Still read by assistive technologies, which the line above is hidden from. */
  .ui-journey__steps {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}
</style>
