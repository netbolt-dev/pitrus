<script setup lang="ts">
// A section of a page, between two lines: its title and a sentence at the left, its content at the right; on a
// narrow screen, one above the other. As the settings are laid out. Without `aside`, the title sits above.
// `count` writes a number after the title, such as the rows of the list below it. `step` makes the section a step of
// a form taken in order (protecting a database): its number, or a tick once done, before the title, and its state
// written out for assistive technologies.
import { useId } from "vue";

import { useTexts } from "../i18n/index.js";
import type { SectionStepState } from "./types.js";
import UiIcon from "./UiIcon.vue";

withDefaults(
  defineProps<{
    title: string;
    description?: string | undefined;
    aside?: boolean;
    count?: number | string | undefined;
    step?: { number: number; state: SectionStepState } | undefined;
  }>(),
  { description: undefined, aside: true, count: undefined, step: undefined },
);
const id = useId();
const { t } = useTexts();
const STATE = {
  done: "kit.stepDone",
  current: "kit.stepCurrent",
  todo: "kit.stepTodo",
} as const satisfies Record<SectionStepState, string>;
</script>

<template>
  <section :class="['ui-section', { 'ui-section--aside': aside }]" :aria-labelledby="id">
    <div class="ui-section__intro">
      <div class="ui-section__head">
        <span v-if="step" :class="['ui-section__step', `ui-section__step--${step.state}`]" aria-hidden="true">
          <UiIcon v-if="step.state === 'done'" name="check" :size="12" />
          <template v-else>{{ step.number }}</template>
        </span>
        <h2 :id="id" class="ui-section__title">
          {{ title }}<span v-if="step" class="visually-hidden">, {{ t(STATE[step.state]) }}</span>
        </h2>
        <span v-if="count !== undefined" class="ui-section__count">{{ count }}</span>
      </div>
      <p v-if="description" class="ui-section__description">{{ description }}</p>
    </div>
    <div class="ui-section__body"><slot /></div>
  </section>
</template>

<style>
.ui-section {
  display: grid;
  gap: 16px;
  padding: 28px 0;
  border-top: 1px solid var(--line);
}

.ui-section--aside {
  grid-template-columns: minmax(0, 260px) minmax(0, 1fr);
  gap: 16px 48px;
}

@media (width <= 760px) {
  .ui-section--aside {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ui-section__intro {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ui-section__head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ui-section__title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

.ui-section__count {
  font-size: 13px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.ui-section__step {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}

.ui-section__step--current {
  border-color: transparent;
  background: var(--text);
  color: var(--bg);
}

.ui-section__step--done {
  border-color: transparent;
  background: color-mix(in srgb, var(--ok) 16%, transparent);
  color: var(--ok);
}

.ui-section__description {
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}

.ui-section__body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
</style>
