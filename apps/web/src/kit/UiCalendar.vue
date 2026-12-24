<script setup lang="ts">
// A month to pick a day from, with the keyboard of the WAI-ARIA APG Date Picker grid. Days outside the bounds, and
// those a rule says are unavailable (no restorable minute that day), are shown greyed and cannot be picked; a day the
// rule marks (a gap takes some of its minutes) carries a dot under its number, and says so to assistive technologies.
// `fill` spreads the month over the width of its column, its days set off from those that cannot be picked, as in
// the choice of a minute. Part of UiDateField and UiDateTimePicker: a screen does not use it alone, since a date can
// always be typed.
import type { DateValue } from "@internationalized/date";
import {
  CalendarCell,
  CalendarCellTrigger,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHead,
  CalendarGridRow,
  CalendarHeadCell,
  CalendarHeader,
  CalendarHeading,
  CalendarNext,
  CalendarPrev,
  CalendarRoot,
} from "reka-ui";

import { defined } from "./defined.js";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    minValue?: DateValue | undefined;
    maxValue?: DateValue | undefined;
    initialFocus?: boolean;
    isUnavailable?: ((day: DateValue) => boolean) | undefined;
    isMarked?: ((day: DateValue) => boolean) | undefined;
    /** What a marked day's dot means, read after the day by assistive technologies. */
    markLabel?: string | undefined;
    fill?: boolean;
    /** The day whose month shows while none is chosen: today's otherwise. */
    startAt?: DateValue | undefined;
  }>(),
  {
    minValue: undefined,
    maxValue: undefined,
    isUnavailable: undefined,
    isMarked: undefined,
    markLabel: undefined,
    startAt: undefined,
  },
);
const model = defineModel<DateValue | undefined>();
const marked = (day: DateValue) => props.isMarked?.(day) === true;
</script>

<template>
  <CalendarRoot
    v-slot="{ weekDays, grid }"
    :model-value="model ?? null"
    :class="['ui-calendar', { 'ui-calendar--fill': fill }]"
    v-bind="
      defined({
        minValue: props.minValue,
        maxValue: props.maxValue,
        isDateUnavailable: props.isUnavailable,
        defaultPlaceholder: props.startAt,
      })
    "
    :initial-focus="initialFocus"
    weekday-format="short"
    fixed-weeks
    prevent-deselect
    @update:model-value="(value) => value !== undefined && !Array.isArray(value) && (model = value)"
  >
    <CalendarHeader class="ui-calendar__header">
      <CalendarPrev class="ui-icon-button ui-icon-button--sm"><UiIcon name="chevronLeft" :size="14" /></CalendarPrev>
      <CalendarHeading class="ui-calendar__heading" />
      <CalendarNext class="ui-icon-button ui-icon-button--sm"><UiIcon name="chevronRight" :size="14" /></CalendarNext>
    </CalendarHeader>
    <CalendarGrid v-for="month in grid" :key="month.value.toString()" class="ui-calendar__grid">
      <CalendarGridHead>
        <CalendarGridRow class="ui-calendar__row">
          <CalendarHeadCell v-for="day in weekDays" :key="day" class="ui-calendar__weekday">{{ day }}</CalendarHeadCell>
        </CalendarGridRow>
      </CalendarGridHead>
      <CalendarGridBody>
        <CalendarGridRow v-for="(week, index) in month.rows" :key="index" class="ui-calendar__row">
          <CalendarCell v-for="day in week" :key="day.toString()" :date="day" class="ui-calendar__cell">
            <CalendarCellTrigger :day="day" :month="month.value" class="ui-calendar__day mono">
              {{ day.day }}
              <template v-if="marked(day)">
                <span class="ui-calendar__mark" aria-hidden="true" />
                <span v-if="markLabel" class="visually-hidden">, {{ markLabel }}</span>
              </template>
            </CalendarCellTrigger>
          </CalendarCell>
        </CalendarGridRow>
      </CalendarGridBody>
    </CalendarGrid>
  </CalendarRoot>
</template>

<style>
.ui-calendar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: max-content;
}

.ui-calendar--fill {
  width: 100%;
}

.ui-calendar__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ui-calendar__heading {
  font-size: 13px;
  font-weight: 600;
}

/* The first letter of the month only: a capital on every word would write "Diciembre De 2026". */
.ui-calendar__heading::first-letter {
  text-transform: uppercase;
}

.ui-calendar__grid {
  border-collapse: collapse;
}

.ui-calendar__row {
  display: grid;
  grid-template-columns: repeat(7, 34px);
}

.ui-calendar--fill .ui-calendar__row {
  grid-template-columns: repeat(7, minmax(34px, 1fr));
}

.ui-calendar__weekday {
  height: 24px;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted);
  text-align: center;
}

.ui-calendar__cell {
  padding: 1px;
  text-align: center;
}

.ui-calendar--fill .ui-calendar__cell {
  padding: 2px;
}

.ui-calendar__day {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 30px;
  border-radius: var(--radius);
  font-size: 12px;
  cursor: pointer;
  outline: none;
}

.ui-calendar--fill .ui-calendar__day {
  width: 100%;
  background: var(--raised);
  font-weight: 600;
}

.ui-calendar__day:hover {
  background: var(--hover);
}

.ui-calendar__day:focus-visible {
  outline: 2px solid var(--accent);
}

.ui-calendar__day[data-today] {
  color: var(--accent-text);
  font-weight: 600;
}

.ui-calendar__day[data-outside-view] {
  color: var(--subtle);
}

.ui-calendar__day[data-selected] {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}

.ui-calendar__day[data-disabled],
.ui-calendar__day[data-unavailable] {
  color: color-mix(in srgb, var(--subtle) 55%, transparent);
  cursor: default;
  background: none;
  font-weight: 400;
}

.ui-calendar__mark {
  position: absolute;
  bottom: 3px;
  left: 50%;
  width: 4px;
  height: 4px;
  margin-left: -2px;
  border-radius: 999px;
  background: var(--warn);
}

.ui-calendar__day[data-selected] .ui-calendar__mark {
  background: var(--on-accent);
}
</style>
