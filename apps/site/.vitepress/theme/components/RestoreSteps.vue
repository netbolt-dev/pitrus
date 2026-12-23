<script setup lang="ts">
// The restore in the steps the person goes through, numbered: in a row when the figure is wide enough, in two rows of
// two below that, in a column on a phone. An ordered list, which reads in order without the drawing. Beside the
// restore's carousel, each card is a button that shows its step's slide, and the card of the slide shown is lit
// (`active`); a card under the pointer shows it apart from the lit one. The cards carry the steps alone, the slides
// never do. On a narrow screen the carousel's cards give way to a row of four numbered buttons, with the step shown
// under them: the step and its slide then fit in one screen of a phone. Beside the carousel's slides, where it is
// wide, the cards make a list, each its number beside its text, every card as high as the tallest. While the carousel
// turns on its own (`progress`, the time a slide stays, in milliseconds), a bar fills along the foot of the lit step
// until the next.
import type { IconName } from "./SiteIcon.vue";
import SiteIcon from "./SiteIcon.vue";
import { useTexts } from "../texts.ts";

defineProps<{ active?: number | undefined; selectable?: boolean; progress?: number | undefined }>();
const emit = defineEmits<{ select: [index: number] }>();

const t = useTexts();
const ICONS: readonly IconName[] = ["clock", "restored", "check", "switch"];
</script>

<template>
  <figure class="restore-steps" :class="{ selectable }">
    <figcaption class="visually-hidden">{{ t.restoreSteps.title }}</figcaption>
    <ol class="cards">
      <li v-for="(step, index) in t.restoreSteps.steps" :key="step.title">
        <component
          :is="selectable ? 'button' : 'div'"
          :type="selectable ? 'button' : undefined"
          class="card"
          :class="{ active: index === active }"
          :aria-current="selectable && index === active ? 'true' : undefined"
          :data-step="index"
          @click="selectable && emit('select', index)"
        >
          <span class="head">
            <span class="number" aria-hidden="true">{{ index + 1 }}</span>
            <SiteIcon :name="ICONS[index] ?? 'check'" :size="22" />
          </span>
          <strong>{{ step.title }}</strong>
          <span class="note">{{ step.note }}</span>
          <span
            v-if="progress !== undefined && index === active"
            :key="`progress-${index}`"
            class="progress"
            :style="{ animationDuration: `${progress}ms` }"
            aria-hidden="true"
          ></span>
        </component>
      </li>
    </ol>
    <div v-if="selectable" class="compact">
      <ol class="numbers">
        <li v-for="(step, index) in t.restoreSteps.steps" :key="step.title">
          <button
            type="button"
            class="number-button"
            :class="{ active: index === active }"
            :aria-current="index === active ? 'true' : undefined"
            :data-step="index"
            @click="emit('select', index)"
          >
            {{ index + 1 }}<span class="visually-hidden">. {{ step.title }}</span>
          </button>
        </li>
      </ol>
      <span class="progress-track" aria-hidden="true">
        <span
          v-if="progress !== undefined"
          :key="`progress-${active ?? 0}`"
          class="progress"
          :style="{ animationDuration: `${progress}ms` }"
        ></span>
      </span>
      <div class="shown">
        <p
          v-for="(step, index) in t.restoreSteps.steps"
          :key="step.title"
          class="shown-step"
          :class="{ current: index === (active ?? 0) }"
          :data-testid="index === (active ?? 0) ? 'step-shown' : undefined"
        >
          <SiteIcon :name="ICONS[index] ?? 'check'" :size="20" />
          <strong>{{ step.title }}</strong>
          <span class="note">{{ step.note }}</span>
        </p>
      </div>
    </div>
  </figure>
</template>

<style scoped>
.restore-steps {
  container-type: inline-size;
  margin: 28px 0;
}

/* In a column each card as high as its text; in rows, every card as high as the tallest. */
.cards {
  display: grid;
  grid-template-columns: 1fr;
  grid-auto-rows: auto;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  display: flex;
  margin: 0;
}

.card {
  position: relative;
  overflow: hidden;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  line-height: 20px;
  text-align: left;
  transition:
    border-color 0.3s ease,
    background-color 0.3s ease;
}

button.card {
  cursor: pointer;
}

/* Under the pointer, a card that is not lit: a stronger line and the ground of a hovered row, never the lit card's. */
button.card:not(.active):hover {
  border-color: var(--subtle);
  background: var(--hover);
}

button.card:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 2px;
}

.card.active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}

.head {
  display: flex;
  gap: 10px;
  align-items: center;
  color: var(--accent-text);
}

.number {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--on-accent);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
}

strong {
  font-size: 15px;
}

.note {
  color: var(--muted);
  font-size: 14px;
}

@container (min-width: 480px) {
  .cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-auto-rows: 1fr;
  }
}

@container (min-width: 880px) {
  .cards {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

/*
 * Beside the carousel's slides: a list, the number beside the title and its note, without the icon, each card as high
 * as the tallest.
 */
@container carousel (min-width: 880px) {
  .selectable .cards {
    grid-auto-rows: 1fr;
    gap: 8px;
  }

  .selectable .card {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    align-content: start;
    column-gap: 12px;
    row-gap: 2px;
    padding: 12px 14px 14px;
  }

  .selectable .head {
    grid-row: span 2;
    align-self: start;
  }

  .selectable .head .site-icon {
    display: none;
  }
}

/* The carousel's steps on a narrow screen: four numbered buttons, and the step shown under them. */
.compact {
  display: none;
}

@container carousel (max-width: 639.98px) {
  .selectable .cards {
    display: none;
  }

  .selectable .compact {
    display: block;
  }
}

.numbers {
  display: flex;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.numbers li {
  margin: 0;
}

.number-button {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  background: var(--surface);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
}

.number-button:not(.active):hover {
  border-color: var(--subtle);
  background: var(--hover);
}

.number-button:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 2px;
}

.number-button.active {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}

/*
 * The four steps in one cell, the one shown over the others: the box keeps the height of the longest, so that the
 * slide under it stays in place while the carousel turns.
 */
.shown {
  display: grid;
  margin: 12px 0 0;
}

.shown-step {
  display: flex;
  flex-wrap: wrap;
  grid-area: 1 / 1;
  gap: 4px 8px;
  align-content: start;
  align-items: center;
  margin: 0;
  color: var(--accent-text);
  line-height: 20px;
  visibility: hidden;
}

.shown-step.current {
  visibility: visible;
}

.shown-step strong {
  color: var(--text);
}

.shown-step .note {
  flex-basis: 100%;
}

/*
 * The time a slide has left: a bar of 2 px along the foot of the lit card, flush with its edge, or a line under the
 * numbers, that fills from the left.
 */
.progress {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  background: var(--accent-text);
  transform: scaleX(0);
  transform-origin: left;
  animation-name: fill;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}

.progress-track {
  position: relative;
  display: block;
  height: 2px;
  margin: 12px 0 0;
  overflow: hidden;
  border-radius: 1px;
  background: var(--line);
}

@keyframes fill {
  to {
    transform: scaleX(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .card {
    transition: none;
  }

  .progress {
    display: none;
  }
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
