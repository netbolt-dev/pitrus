<script setup lang="ts">
// Steps. Rule: a procedure shows each step, done, in progress, next (the one it starts with, before the person starts
// it), waiting for the person, to do, failed, or skipped (nothing to do), with its detail; the state is written out
// for assistive technologies, not only drawn. With a `title`, the steps sit in a frame under it, with how many are
// behind. A step with a `key` may show content under it, through the slot `step-<key>`. Its `note`, a few words on its
// line, sits at the end of the line for a step that waits for the person or failed, in their colour. A journey of
// pages taken in order is UiJourney. Patterns: GOV.UK Task list, Vercel Deployments.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import type { Step, StepState } from "./types.js";
import UiIcon from "./UiIcon.vue";
import UiSpinner from "./UiSpinner.vue";

const props = withDefaults(defineProps<{ label: string; steps: Step[]; title?: string | undefined }>(), {
  title: undefined,
});
const { t } = useTexts();
const STATE = {
  done: "kit.stepDone",
  current: "kit.stepCurrent",
  next: "kit.stepNext",
  waiting: "kit.stepWaiting",
  todo: "kit.stepTodo",
  failed: "kit.stepFailed",
  skipped: "kit.stepSkipped",
} as const satisfies Record<StepState, string>;
/** The states of the step the procedure is at: the one that runs, runs first, or waits for the person. */
const CURRENT = new Set<StepState>(["current", "next", "waiting"]);
const behind = computed(() => props.steps.filter((step) => step.state === "done" || step.state === "skipped").length);
</script>

<template>
  <component
    :is="title ? 'section' : 'div'"
    :class="{ 'ui-steps-frame': title }"
    :aria-label="title ? label : undefined"
  >
    <div v-if="title" class="ui-steps-frame__head">
      <h2 class="ui-steps-frame__title">{{ title }}</h2>
      <span class="ui-steps-frame__count">{{ t("kit.stepsBehind", { done: behind, total: steps.length }) }}</span>
    </div>
    <ol class="ui-steps" :aria-label="title ? undefined : label">
      <li
        v-for="step in steps"
        :key="step.label"
        :class="['ui-step', `ui-step--${step.state}`]"
        :aria-current="CURRENT.has(step.state) ? 'step' : undefined"
      >
        <span class="ui-step__mark" aria-hidden="true">
          <UiIcon v-if="step.state === 'done'" name="check" :size="12" />
          <UiSpinner v-else-if="step.state === 'current'" :size="14" />
          <UiIcon v-else-if="step.state === 'failed'" name="x" :size="12" />
          <UiIcon v-else-if="step.state === 'waiting'" name="alert" :size="11" />
        </span>
        <span class="ui-step__text">
          <span class="ui-step__label">
            {{ step.label }}<span class="visually-hidden">, {{ t(STATE[step.state]) }}</span>
            <span v-if="step.note" class="ui-step__note">{{ step.note }}</span>
          </span>
          <span v-if="step.detail" class="ui-step__detail">{{ step.detail }}</span>
          <span v-if="step.key && $slots[`step-${step.key}`]" class="ui-step__content">
            <slot :name="`step-${step.key}`" />
          </span>
        </span>
      </li>
    </ol>
  </component>
</template>

<style>
.ui-steps-frame {
  padding: 16px 20px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.ui-steps-frame__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}

.ui-steps-frame__title {
  font-size: 13px;
  font-weight: 600;
}

.ui-steps-frame__count {
  font-size: 12px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.ui-steps {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-step {
  display: flex;
  gap: 12px;
  padding: 8px 0;
}

.ui-step__mark {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
}

.ui-step--done .ui-step__mark {
  border-color: transparent;
  background: color-mix(in srgb, var(--ok) 16%, transparent);
  color: var(--ok);
}

.ui-step--current .ui-step__mark {
  border-color: var(--info);
  color: var(--info);
}

.ui-step--next .ui-step__mark {
  border-color: var(--info);
}

.ui-step--waiting .ui-step__mark {
  border: 1.5px solid var(--warn);
  color: var(--warn);
}

.ui-step--failed .ui-step__mark {
  border-color: transparent;
  background: color-mix(in srgb, var(--err) 16%, transparent);
  color: var(--err);
}

.ui-step--skipped .ui-step__mark {
  border-style: dashed;
}

.ui-step__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.ui-step__label {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
}

.ui-step--failed .ui-step__label {
  color: var(--err);
}

.ui-step--todo .ui-step__label,
.ui-step--skipped .ui-step__label {
  color: var(--muted);
}

.ui-step--current .ui-step__label,
.ui-step--next .ui-step__label,
.ui-step--waiting .ui-step__label {
  font-weight: 500;
}

.ui-step__note {
  margin-left: 8px;
  font-size: 12px;
  font-weight: 400;
  color: var(--muted);
}

.ui-step--waiting .ui-step__note,
.ui-step--failed .ui-step__note {
  margin-left: auto;
  padding-left: 12px;
}

.ui-step--waiting .ui-step__note {
  color: var(--warn);
}

.ui-step--failed .ui-step__note {
  color: var(--err);
}

.ui-step__detail {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-step__content {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
</style>
