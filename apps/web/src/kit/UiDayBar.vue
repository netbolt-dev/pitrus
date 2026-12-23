<script setup lang="ts">
// A bar of days, one cell per day, oldest at the left, coloured by its state: green, all restorable; yellow, a gap;
// red, nothing restorable; grey, not covered yet; hatched grey, no longer kept. Rule: a summary that opens a detail: a
// click on a day chooses it (a ring), and the screen shows that day below (UiDayBand). Each cell says its day and state
// in words to assistive technologies, and in its tooltip; the colour only confirms it, and a legend near the bar names
// each colour (`ui-day-bar__swatch`). One stop of the keyboard, a list of days: the arrows choose the day before or
// after, Home and End the first and the last. So the cells may stay narrow in a table, as one control.
// Patterns: Atlassian Statuspage, GitHub contributions, WAI-ARIA APG Listbox.
import { useId } from "vue";

import type { Day } from "./types.js";
import UiTooltip from "./UiTooltip.vue";

const props = defineProps<{ label: string; days: Day[] }>();
const chosen = defineModel<string | undefined>({ default: undefined });
const id = useId();

function cellId(key: string): string {
  return `${id}-${key}`;
}

function move(event: KeyboardEvent): void {
  const last = props.days.length - 1;
  const at = props.days.findIndex((day) => day.key === chosen.value);
  const steps: Record<string, number> = {
    ArrowLeft: at < 0 ? last : Math.max(0, at - 1),
    ArrowRight: at < 0 ? last : Math.min(last, at + 1),
    Home: 0,
    End: last,
  };
  const next = steps[event.key];
  const day = next === undefined ? undefined : props.days[next];
  if (day === undefined) return;
  event.preventDefault();
  chosen.value = day.key;
}
</script>

<template>
  <div
    class="ui-day-bar"
    role="listbox"
    aria-orientation="horizontal"
    tabindex="0"
    :aria-label="label"
    :aria-activedescendant="chosen === undefined ? undefined : cellId(chosen)"
    @keydown="move"
  >
    <UiTooltip v-for="day in days" :key="day.key" :text="day.tip">
      <span
        :id="cellId(day.key)"
        role="option"
        :class="['ui-day-bar__day', `ui-day-bar__day--${day.tone}`]"
        :aria-label="day.label"
        :aria-selected="chosen === day.key"
        @click="chosen = day.key"
      />
    </UiTooltip>
  </div>
</template>

<style>
.ui-day-bar {
  display: flex;
  gap: 3px;
  height: 24px;
}

.ui-day-bar__day {
  flex: 1;
  min-width: 6px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  cursor: pointer;
}

.ui-day-bar__day--ok {
  background: var(--ok);
}

.ui-day-bar__day--warn {
  background: var(--warn);
}

.ui-day-bar__day--err {
  background: var(--err);
}

.ui-day-bar__day--none {
  background: var(--line-strong);
}

/* No longer kept: grey as a day not covered, told apart by its hatching, never red, which would announce a failure. */
.ui-day-bar__day--gone {
  background: repeating-linear-gradient(135deg, var(--line-strong) 0 2px, var(--raised) 2px 4px);
}

/* The swatch of a legend under a bar, in the colour of a tone: `ui-day-bar__day--<tone>` beside it. */
.ui-day-bar__swatch {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 12px;
  border-radius: 2px;
}

.ui-day-bar:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
  border-radius: 4px;
}

.ui-day-bar__day[aria-selected="true"] {
  box-shadow:
    0 0 0 1.5px var(--bg),
    0 0 0 3px var(--text);
}
</style>
