<script setup lang="ts">
// Date and time within a window of ranges. Rule: the day typed or picked in the month, always shown, the minute
// typed or picked in the columns of hours and minutes, always shown, then the result read back in full words, with
// UTC: the one place where UTC shows without hovering. A line under the columns says which minutes of the day can be
// chosen. The ranges are instants (ISO 8601, UTC), whole minutes, both ends included, which may move while the
// screen is open (new log arrives, retention advances); the minutes between two ranges are a gap, whose two bounds
// can be chosen and whose inside cannot. A day or an hour without a minute to choose is greyed and cannot be picked;
// one a gap takes minutes from carries a dot, which a legend names. A minute typed inside a gap is shown, in red,
// with the minute before the gap and the one after it to take instead. `missing` says why nothing came in since the
// end of the last range, up to now: a gap too, open, whose only bound is that end. The value is the instant chosen,
// in UTC, while it can be chosen, and undefined otherwise, or while a part is empty. Nothing is chosen until the
// person or the screen does it: the picker never proposes a minute of its own, which could be the one after a
// mistake; `prompt` says which one to look for. An instant the screen sets is shown, to the minute; an empty one
// empties the fields. A time that a change of clock repeats (the hour the clock goes back) shows twice in the column
// of hours, and asks which of its two passes when typed, each with its offset and its UTC; a time it skips (the hour
// the clock goes forward) is missing from the column, and refused when typed with a line that says so, rather than
// read as another minute (architecture, section 7). `shortcuts`, first of all, choose a minute some time before now,
// the nearest one that can be chosen; one that falls before the window is left out. On a phone, a strip of days and
// two wheels take the place of the month and the columns, and the "bar" slot (the gesture's button) goes at the
// bottom of the screen with the minute read back. `zone` shows another time zone than the browser's, for the gallery
// and the tests only.
// Patterns: Supabase PITR, Neon Restore, GOV.UK Dates.
import {
  type DateValue,
  fromDate,
  getLocalTimeZone,
  Time,
  toCalendarDate,
  toCalendarDateTime,
  toZoned,
} from "@internationalized/date";
import { DateFieldInput, DateFieldRoot } from "reka-ui";
import { computed, onScopeDispose, ref, shallowRef, useId, watch } from "vue";

import { useTexts } from "../i18n/index.js";
import {
  dayBounds,
  dayParts,
  dayState,
  holeAt,
  holesOf,
  hoursOf,
  hourState,
  MINUTE,
  nearestReachable,
  reachable,
  wholeMinutes,
} from "./minutes.js";
import { useNarrow } from "./narrow.js";
import { formatDay, relativeTime } from "./time.js";
import type { StripDay, TimeOption, TimeShortcut, WheelOption } from "./types.js";
import UiActionBar from "./UiActionBar.vue";
import UiCalendar from "./UiCalendar.vue";
import UiDayStrip from "./UiDayStrip.vue";
import UiIcon from "./UiIcon.vue";
import UiRadioGroup from "./UiRadioGroup.vue";
import UiTimeField from "./UiTimeField.vue";
import UiWheel from "./UiWheel.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    dayLabel: string;
    timeLabel: string;
    ranges: readonly { readonly start: string; readonly end: string }[];
    missing?: string | undefined;
    shortcuts?: TimeShortcut[];
    prompt?: string | undefined;
    zone?: string | undefined;
  }>(),
  { missing: undefined, shortcuts: () => [], prompt: undefined, zone: undefined },
);
const model = defineModel<string | undefined>();
const { t, locale } = useTexts();
const id = useId();
const narrow = useNarrow();
const zone = computed(() => props.zone ?? getLocalTimeZone());

/** Now, to the half minute: the open gap runs up to it, and the read back says how long ago the minute was. */
const now = ref(Date.now());
const ticking = setInterval(() => {
  now.value = Date.now();
}, 30_000);
onScopeDispose(() => {
  clearInterval(ticking);
});

const ranges = computed(() =>
  wholeMinutes(props.ranges.map((range) => ({ start: Date.parse(range.start), end: Date.parse(range.end) }))),
);
const holes = computed(() => holesOf(ranges.value, props.missing === undefined ? undefined : now.value));
const min = computed(() => ranges.value[0]?.start);
const max = computed(() => ranges.value.at(-1)?.end);
const firstDay = computed(() =>
  min.value === undefined ? undefined : toCalendarDate(fromDate(new Date(min.value), zone.value)),
);
const lastDay = computed(() =>
  max.value === undefined ? undefined : toCalendarDate(fromDate(new Date(max.value), zone.value)),
);

// Shallow: the date classes keep private fields, which a deep ref would hide from their types.
const day = shallowRef<DateValue | undefined>();
const time = shallowRef<Time | undefined>();
/** Of a time a change of clock repeats, the pass chosen: the first, or the second once the clock went back. */
const pass = shallowRef<"earlier" | "later">("earlier");

/**
 * The two instants of the day and time shown: the same one, but at an hour the clock goes back, which gives the time
 * twice, and at an hour it goes forward, which gives it never (each instant then reads as another time).
 */
const passes = computed(() => {
  if (!day.value || !time.value) {
    return undefined;
  }
  const local = toCalendarDateTime(day.value, time.value);
  return {
    earlier: toZoned(local, zone.value, "earlier").toDate(),
    later: toZoned(local, zone.value, "later").toDate(),
  };
});
/** Whether an instant reads, in the time zone, as the time shown. */
const readsAsShown = (instant: Date) => {
  const read = fromDate(instant, zone.value);
  return read.hour === time.value?.hour && read.minute === time.value.minute;
};
const repeated = computed(
  () =>
    passes.value !== undefined &&
    passes.value.earlier.getTime() !== passes.value.later.getTime() &&
    readsAsShown(passes.value.earlier) &&
    readsAsShown(passes.value.later),
);
const skipped = computed(
  () => passes.value !== undefined && !readsAsShown(passes.value.earlier) && !readsAsShown(passes.value.later),
);

/** Shows an instant in the fields; the value is a minute, so its seconds are left out. */
function show(instant: string | number | undefined): void {
  if (instant === undefined) {
    day.value = undefined;
    time.value = undefined;
    return;
  }
  const shown = fromDate(new Date(instant), zone.value);
  day.value = toCalendarDate(shown);
  time.value = new Time(shown.hour, shown.minute);
  const later = toZoned(toCalendarDateTime(day.value, time.value), zone.value, "later").toDate();
  pass.value = repeated.value && later.getTime() === shown.toDate().setSeconds(0, 0) ? "later" : "earlier";
}

show(model.value);

const chosen = computed(() =>
  passes.value === undefined || skipped.value ? undefined : passes.value[repeated.value ? pass.value : "earlier"],
);
const chosenAt = computed(() => chosen.value?.getTime());
const valid = computed(() => chosenAt.value !== undefined && reachable(ranges.value, chosenAt.value));
const hole = computed(() => (chosenAt.value === undefined ? undefined : holeAt(holes.value, chosenAt.value)));
// Derived from the instant and from the ranges: a range that moves updates the value at once.
const value = computed(() => (valid.value ? chosen.value?.toISOString() : undefined));

const sameInstant = (a: string | undefined, b: string | undefined) =>
  a === b || (a !== undefined && b !== undefined && new Date(a).getTime() === new Date(b).getTime());

watch(
  value,
  (instant) => {
    if (!sameInstant(instant, model.value)) {
      model.value = instant;
    }
  },
  { immediate: true },
);
// An instant the screen sets, rather than the one these fields gave it.
watch(model, (instant) => {
  if (!sameInstant(instant, value.value)) {
    show(instant);
  }
});
// Another time zone shows the same instant at another time.
watch(zone, () => {
  show(model.value);
});

/** Takes a minute: one of a shortcut, of a gap's bounds, never one that cannot be chosen. */
function take(at: number | undefined): void {
  const minute = at === undefined ? undefined : nearestReachable(ranges.value, holes.value, at);
  if (minute !== undefined) show(minute);
}

// --- The day ------------------------------------------------------------------------------------------------------

const stateOf = (candidate: DateValue) => dayState(ranges.value, holes.value, candidate, zone.value);
const dayReachable = computed(() => day.value !== undefined && stateOf(day.value).reachable);
const isUnavailable = (candidate: DateValue) => !stateOf(candidate).reachable;
const isMarked = (candidate: DateValue) => stateOf(candidate).marked;

const reachableShortcuts = computed(() =>
  props.shortcuts.filter((shortcut) => min.value !== undefined && now.value - shortcut.ago >= min.value),
);

/** Picks a day from the month or the strip: the same time on it, or the nearest minute that can be chosen. */
function pickDay(picked: DateValue | undefined): void {
  if (picked === undefined) return;
  day.value = toCalendarDate(picked);
  if (chosenAt.value !== undefined && !reachable(ranges.value, chosenAt.value)) take(chosenAt.value);
}

// --- The hours and minutes ----------------------------------------------------------------------------------------

const two = (count: number) => String(count).padStart(2, "0");
const dayHours = computed(() => (day.value === undefined ? [] : hoursOf(day.value, zone.value)));
const hourOptions = computed<TimeOption[] | undefined>(() =>
  day.value === undefined
    ? undefined
    : dayHours.value.map((hour) => {
        const state = hourState(ranges.value, holes.value, hour);
        return {
          key: `${String(hour.hour)}-${hour.pass}`,
          value: hour.hour,
          label: two(hour.hour),
          disabled: !state.reachable,
          marked: state.marked,
          description: !state.reachable
            ? t("kit.notReachable")
            : state.marked
              ? t("kit.withGap")
              : hour.pass === "later"
                ? t("kit.secondPassShort")
                : undefined,
        };
      }),
);
const hourKey = computed(() =>
  time.value === undefined ? undefined : `${String(time.value.hour)}-${repeated.value ? pass.value : "earlier"}`,
);
const shownHour = computed(() => dayHours.value.find((hour) => `${String(hour.hour)}-${hour.pass}` === hourKey.value));
const minuteOptions = computed<TimeOption[] | undefined>(() => {
  const hour = shownHour.value;
  if (hour === undefined) return undefined;
  return Array.from({ length: 60 }, (_, minute) => {
    const open = reachable(ranges.value, hour.start + minute * MINUTE);
    return {
      key: String(minute),
      value: minute,
      label: two(minute),
      disabled: !open,
      ...(open ? {} : { description: t("kit.notReachable") }),
    };
  });
});

function pickHour(key: string): void {
  pass.value = key.endsWith("-later") ? "later" : "earlier";
}

function pickHourKey(key: string | undefined): void {
  const option = hourOptions.value?.find((candidate) => candidate.key === key);
  if (option === undefined) return;
  time.value = new Time(option.value, time.value?.minute ?? 0);
  pickHour(option.key);
}

function pickMinuteKey(key: string | undefined): void {
  if (key === undefined) return;
  time.value = new Time(time.value?.hour ?? 0, Number(key));
}

// --- What is said -------------------------------------------------------------------------------------------------

const clock = (at: number) =>
  new Intl.DateTimeFormat(locale.value, {
    timeZone: zone.value,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
const dayAndClock = (at: number) =>
  new Intl.DateTimeFormat(locale.value, {
    timeZone: zone.value,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
const sameDay = (at: number) =>
  day.value !== undefined && toCalendarDate(fromDate(new Date(at), zone.value)).compare(day.value) === 0;
/** A time of the day shown, or with its day when it falls on another. */
const when = (at: number) => (sameDay(at) ? clock(at) : dayAndClock(at));
const long = (instant: Date) => {
  const text = new Intl.DateTimeFormat(locale.value, {
    timeZone: zone.value,
    dateStyle: "full",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(instant);
  return text.charAt(0).toLocaleUpperCase(locale.value) + text.slice(1);
};
const short = (instant: Date) =>
  new Intl.DateTimeFormat(locale.value, {
    timeZone: zone.value,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
const utcClock = (instant: Date) =>
  new Intl.DateTimeFormat(locale.value, { timeZone: "UTC", timeStyle: "short", hourCycle: "h23" }).format(instant);
const utcFull = (instant: Date) =>
  new Intl.DateTimeFormat(locale.value, {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(instant);
const longBound = (at: number) =>
  new Intl.DateTimeFormat(locale.value, {
    timeZone: zone.value,
    dateStyle: "full",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(new Date(at));
/** The offset of the time zone, as "UTC+1". */
const offset = computed(() => {
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone: zone.value, timeZoneName: "shortOffset" })
      .formatToParts(chosen.value ?? new Date(now.value))
      .find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  return name.replace(/^GMT/u, "UTC");
});

/** Which minutes of the day can be chosen: from when, until when, but for the gaps. */
const dayLine = computed(() => {
  if (day.value === undefined || !dayReachable.value) return undefined;
  const parts = dayParts(ranges.value, day.value, zone.value);
  const bounds = dayBounds(day.value, zone.value);
  const first = parts[0];
  const last = parts.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const today = toCalendarDate(fromDate(new Date(now.value), zone.value)).compare(day.value) === 0;
  const from = first.start > bounds.start;
  const until = today || last.end < bounds.end - MINUTE;
  const gaps = parts
    .slice(1)
    .map((part, index) => t("kit.lineGap", { from: clock(parts[index]?.end ?? part.start), to: clock(part.start) }));
  const except = gaps.length === 0 ? "" : t("kit.lineExcept", { gaps: gaps.join(t("kit.lineJoin")) });
  const which = today ? t("kit.lineToday") : t("kit.lineThatDay");
  if (from && until) return t("kit.lineBetween", { day: which, from: clock(first.start), to: clock(last.end), except });
  if (from) return t("kit.lineFrom", { day: which, from: clock(first.start), except });
  if (until) return t("kit.lineUntil", { day: which, to: clock(last.end), except });
  return t("kit.lineWhole", { except });
});

/** What refuses the day or the time, said in a line; a gap has its own box. */
const refusal = computed(() => {
  if (skipped.value) return t("kit.skippedTime");
  if (day.value !== undefined && !dayReachable.value) {
    const inside =
      firstDay.value !== undefined &&
      lastDay.value !== undefined &&
      day.value.compare(firstDay.value) >= 0 &&
      day.value.compare(lastDay.value) <= 0;
    if (inside) return t("kit.dayNoBackup", { day: formatDay(day.value, locale.value) });
    if (firstDay.value !== undefined && lastDay.value !== undefined) {
      return t("kit.dayBetween", {
        start: formatDay(firstDay.value, locale.value),
        end: formatDay(lastDay.value, locale.value),
      });
    }
  }
  if (
    chosen.value !== undefined &&
    !valid.value &&
    hole.value === undefined &&
    min.value !== undefined &&
    max.value !== undefined
  ) {
    return t("kit.outsideBounds", { start: longBound(min.value), end: longBound(max.value) });
  }
  return undefined;
});
const invalid = computed(() => refusal.value !== undefined || hole.value !== undefined);

const gapText = computed(() => {
  const found = hole.value;
  if (found === undefined) return "";
  return found.open
    ? t("kit.gapSince", { time: when(found.start), reason: props.missing ?? "" })
    : t("kit.gapBetween", { start: when(found.start), end: when(found.end) });
});
const jumps = computed(() => {
  const found = hole.value;
  if (found === undefined) return [];
  return (found.open ? [found.start] : [found.start, found.end]).filter((at) => reachable(ranges.value, at));
});

const legend = computed(() => holes.value.length > 0);

// --- On a phone ---------------------------------------------------------------------------------------------------

const stripDays = computed<StripDay[]>(() => {
  if (firstDay.value === undefined || lastDay.value === undefined) return [];
  const days: StripDay[] = [];
  for (let at = firstDay.value; at.compare(lastDay.value) <= 0; at = at.add({ days: 1 })) {
    const state = stateOf(at);
    const date = at.toDate("UTC");
    days.push({
      key: at.toString(),
      weekday: new Intl.DateTimeFormat(locale.value, { weekday: "short", timeZone: "UTC" }).format(date),
      day: String(at.day),
      label: new Intl.DateTimeFormat(locale.value, { dateStyle: "full", timeZone: "UTC" }).format(date),
      disabled: !state.reachable,
      marked: state.marked,
    });
  }
  return days;
});
const stripKey = computed({
  get: () => day.value?.toString(),
  set: (key) => {
    const found = stripDays.value.find((candidate) => candidate.key === key);
    if (found !== undefined && firstDay.value !== undefined) {
      const index = stripDays.value.indexOf(found);
      pickDay(firstDay.value.add({ days: index }));
    }
  },
});
const windowDays = computed(() => {
  if (min.value === undefined || max.value === undefined) return "";
  const format = new Intl.DateTimeFormat(locale.value, { timeZone: zone.value, day: "numeric", month: "short" });
  return t("kit.windowDays", { start: format.format(new Date(min.value)), end: format.format(new Date(max.value)) });
});
const hourWheel = computed<WheelOption[]>(() => hourOptions.value ?? []);
const minuteWheel = computed<WheelOption[]>(() => minuteOptions.value ?? []);

const passOptions = computed(() =>
  passes.value === undefined
    ? []
    : [
        { value: "earlier" as const, label: t("kit.firstPass", { time: passLabel(passes.value.earlier) }) },
        { value: "later" as const, label: t("kit.secondPass", { time: passLabel(passes.value.later) }) },
      ],
);
/** A pass of a repeated time: its time with its offset, then in UTC. */
function passLabel(instant: Date): string {
  return t("kit.exactTime", {
    local: `${clock(instant.getTime())} ${
      new Intl.DateTimeFormat(locale.value, { timeZone: zone.value, timeZoneName: "shortOffset" })
        .formatToParts(instant)
        .find((part) => part.type === "timeZoneName")?.value ?? ""
    }`,
    utc: utcClock(instant),
  });
}
const ago = computed(() =>
  chosen.value === undefined
    ? ""
    : relativeTime(chosen.value, { locale: locale.value, now: new Date(now.value), timeZone: zone.value }),
);
</script>

<template>
  <div :class="['ui-datetime', { 'ui-datetime--narrow': narrow }]" role="group" :aria-labelledby="`${id}-title`">
    <template v-if="!narrow">
      <div class="ui-datetime__head">
        <span :id="`${id}-title`" class="ui-datetime__title">{{ label }}</span>
        <span class="ui-datetime__zone">{{ t("kit.deviceTime", { offset }) }}</span>
      </div>
      <div v-if="reachableShortcuts.length > 0" class="ui-datetime__shortcuts ui-datetime__shortcuts--first">
        <button
          v-for="shortcut in reachableShortcuts"
          :key="shortcut.label"
          type="button"
          class="ui-chip ui-chip--large"
          @click="take(now - shortcut.ago)"
        >
          {{ shortcut.label }}
        </button>
      </div>
      <div class="ui-datetime__body">
        <div class="ui-datetime__day">
          <div class="ui-field">
            <span :id="`${id}-day`" class="ui-field__label">{{ dayLabel }}</span>
            <div class="ui-datefield ui-datetime__field">
              <UiIcon name="calendar" :size="14" class="subtle" />
              <DateFieldRoot
                v-slot="{ segments }"
                :model-value="day ?? null"
                class="ui-datefield__segments mono"
                :aria-labelledby="`${id}-day`"
                :aria-invalid="(day !== undefined && !dayReachable) || skipped ? 'true' : undefined"
                :aria-describedby="`${id}-readback`"
                @update:model-value="(typed) => (day = typed)"
              >
                <template v-for="item in segments" :key="item.part">
                  <DateFieldInput v-if="item.part === 'literal'" :part="item.part" class="ui-segment--literal">
                    {{ item.value }}
                  </DateFieldInput>
                  <DateFieldInput v-else :part="item.part" class="ui-segment">{{ item.value }}</DateFieldInput>
                </template>
              </DateFieldRoot>
              <span class="ui-datetime__format" aria-hidden="true">{{ t("kit.dayFormat") }}</span>
            </div>
          </div>
          <UiCalendar
            :model-value="day"
            :min-value="firstDay"
            :max-value="lastDay"
            :start-at="lastDay"
            :is-unavailable="isUnavailable"
            :is-marked="isMarked"
            :mark-label="t('kit.withGap')"
            fill
            @update:model-value="pickDay"
          />
          <p v-if="legend" class="ui-datetime__legend">
            <span class="ui-datetime__dot" aria-hidden="true" />{{ t("kit.markedDays") }}
          </p>
        </div>
        <div class="ui-datetime__time">
          <UiTimeField
            v-model="time"
            :label="timeLabel"
            :hours="hourOptions"
            :minutes="minuteOptions"
            :hour-key="hourKey"
            :invalid="invalid"
            @hour="pickHour"
          />
          <div v-if="hole" class="ui-datetime__gap" role="alert">
            <p class="ui-datetime__gap-title">
              <UiIcon name="alert" :size="14" />{{ t("kit.gapAt", { time: clock(chosenAt ?? 0) }) }}
            </p>
            <p>{{ gapText }}</p>
            <div class="ui-datetime__shortcuts">
              <button v-for="at in jumps" :key="at" type="button" class="ui-chip mono" @click="show(at)">
                {{ when(at) }}
              </button>
            </div>
          </div>
          <p v-else-if="refusal" class="ui-field__error" role="alert">{{ refusal }}</p>
          <p v-else-if="dayLine" class="ui-datetime__line">{{ dayLine }}</p>
          <UiRadioGroup v-if="repeated" v-model="pass" :label="t('kit.repeatedTime')" :options="passOptions" />
        </div>
      </div>
      <p :id="`${id}-readback`" class="ui-datetime__readback" role="status">
        <template v-if="chosen">
          <span class="ui-datetime__local">{{ long(chosen) }}</span>
          <span v-if="valid" class="ui-datetime__utc">
            <span class="mono">{{ t("kit.utc", { time: utcClock(chosen) }) }}</span> · {{ ago }}
          </span>
          <span v-else class="ui-datetime__wrong">
            <span class="ui-datetime__dot ui-datetime__dot--err" aria-hidden="true" />{{
              hole ? t("kit.inGap") : t("kit.outsideWindow")
            }}
          </span>
        </template>
        <span v-else class="ui-datetime__none">{{ prompt ?? t("kit.chooseDay") }}</span>
      </p>
    </template>

    <template v-else>
      <span :id="`${id}-title`" class="visually-hidden">{{ label }}</span>
      <div v-if="reachableShortcuts.length > 0" class="ui-datetime__shortcuts">
        <button
          v-for="shortcut in reachableShortcuts"
          :key="shortcut.label"
          type="button"
          class="ui-chip ui-chip--large"
          @click="take(now - shortcut.ago)"
        >
          {{ shortcut.label }}
        </button>
      </div>
      <div class="ui-datetime__phone-head">
        <span :id="`${id}-day`" class="ui-datetime__phone-label">{{ dayLabel }}</span>
        <span class="muted small">{{ windowDays }}</span>
      </div>
      <div class="ui-datefield ui-datetime__field ui-datetime__field--large">
        <DateFieldRoot
          v-slot="{ segments }"
          :model-value="day ?? null"
          class="ui-datefield__segments mono"
          :aria-labelledby="`${id}-day`"
          :aria-invalid="(day !== undefined && !dayReachable) || skipped ? 'true' : undefined"
          :aria-describedby="`${id}-readback`"
          @update:model-value="(typed) => (day = typed)"
        >
          <template v-for="item in segments" :key="item.part">
            <DateFieldInput v-if="item.part === 'literal'" :part="item.part" class="ui-segment--literal">
              {{ item.value }}
            </DateFieldInput>
            <DateFieldInput v-else :part="item.part" class="ui-segment">{{ item.value }}</DateFieldInput>
          </template>
        </DateFieldRoot>
        <UiIcon name="calendar" :size="18" class="subtle" />
      </div>
      <UiDayStrip v-model="stripKey" :label="dayLabel" :days="stripDays" :mark-label="t('kit.withGap')" />
      <p v-if="refusal && day !== undefined && !dayReachable" class="ui-field__error" role="alert">{{ refusal }}</p>
      <p v-else-if="dayLine" :class="['ui-datetime__line', { 'ui-datetime__line--warn': day && isMarked(day) }]">
        {{ dayLine }}
      </p>
      <div class="ui-datetime__phone-head">
        <span class="ui-datetime__phone-label">{{ timeLabel }}</span>
        <span class="muted small">{{ t("kit.phoneTime") }}</span>
      </div>
      <UiTimeField v-model="time" :label="timeLabel" hide-label large :columns="false" :invalid="invalid" />
      <div class="ui-datetime__wheels">
        <UiWheel
          :model-value="hourKey"
          :label="t('kit.hours')"
          :options="hourWheel"
          @update:model-value="pickHourKey"
        />
        <span class="ui-datetime__colon" aria-hidden="true">:</span>
        <UiWheel
          :model-value="time === undefined ? undefined : String(time.minute)"
          :label="t('kit.minutes')"
          :options="minuteWheel"
          @update:model-value="pickMinuteKey"
        />
      </div>
      <div v-if="hole" class="ui-datetime__gap" role="alert">
        <p class="ui-datetime__gap-title">
          <UiIcon name="alert" :size="14" />{{ t("kit.gapAt", { time: clock(chosenAt ?? 0) }) }}
        </p>
        <p>{{ gapText }}</p>
        <div class="ui-datetime__shortcuts">
          <button v-for="at in jumps" :key="at" type="button" class="ui-chip ui-chip--large mono" @click="show(at)">
            {{ when(at) }}
          </button>
        </div>
      </div>
      <p v-else-if="refusal && (day === undefined || dayReachable)" class="ui-field__error" role="alert">
        {{ refusal }}
      </p>
      <UiRadioGroup v-if="repeated" v-model="pass" :label="t('kit.repeatedTime')" :options="passOptions" />
      <UiActionBar>
        <template #summary>
          <p :id="`${id}-readback`" class="ui-datetime__phone-readback" role="status">
            <template v-if="chosen">
              <strong>{{ short(chosen) }}</strong>
              <span class="mono muted">{{ t("kit.utc", { time: utcClock(chosen) }) }}</span>
            </template>
            <span v-else class="ui-datetime__none">{{ prompt ?? t("kit.chooseDay") }}</span>
          </p>
          <p v-if="hole" class="ui-datetime__wrong">{{ t("kit.minuteNotCovered") }}</p>
        </template>
        <slot name="bar" />
      </UiActionBar>
    </template>
    <span v-if="chosen" class="visually-hidden">{{ t("kit.utc", { time: utcFull(chosen) }) }}</span>
  </div>
</template>

<style>
.ui-datetime {
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}

.ui-datetime__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}

.ui-datetime__title {
  font-size: 14px;
  font-weight: 600;
}

.ui-datetime__zone {
  font-size: 12px;
  color: var(--muted);
}

.ui-datetime__body {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
}

.ui-datetime__day,
.ui-datetime__time {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 20px;
}

.ui-datetime__time {
  border-left: 1px solid var(--line);
}

.ui-datetime__field {
  gap: 10px;
  width: 100%;
  padding: 0 12px;
  background: transparent;
}

.ui-datetime__field .ui-datefield__segments {
  flex: 1;
}

.ui-datetime__format {
  font-size: 12px;
  color: var(--muted);
}

.ui-datetime__legend {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--muted);
}

.ui-datetime__dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--warn);
}

.ui-datetime__dot--err {
  width: 7px;
  height: 7px;
  background: var(--err);
}

.ui-datetime__shortcuts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ui-datetime__shortcuts--first {
  padding: 16px 20px 0;
}

.ui-chip {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}

.ui-chip:hover {
  background: var(--hover);
  color: var(--text);
}

.ui-chip--large {
  height: 36px;
  padding: 0 14px;
  color: var(--text);
  font-size: 14px;
}

.ui-datetime__line {
  font-size: 12px;
  color: var(--muted);
}

.ui-datetime__line--warn {
  color: var(--warn);
}

.ui-datetime__gap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--err) 55%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--err) 8%, transparent);
  font-size: 12px;
  color: var(--muted);
}

.ui-datetime__gap-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.ui-datetime__gap-title svg {
  color: var(--err);
}

.ui-datetime__gap .ui-chip {
  color: var(--text);
  font-size: 13px;
}

.ui-datetime__none {
  color: var(--muted);
}

.ui-datetime__readback {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  margin: 0;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  border-radius: 0 0 var(--radius-lg) var(--radius-lg);
  background: var(--raised);
}

.ui-datetime__local {
  font-weight: 600;
}

.ui-datetime__utc {
  font-size: 12px;
  color: var(--muted);
}

.ui-datetime__wrong {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--err);
}

.ui-datetime--narrow {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border: 0;
  background: none;
}

.ui-datetime__phone-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-top: 8px;
}

.ui-datetime__phone-label {
  font-size: 15px;
  font-weight: 600;
}

.ui-datetime__field--large {
  height: 48px;
  border-radius: var(--radius-md);
}

.ui-datetime__field--large .ui-datefield__segments {
  font-size: 17px;
}

.ui-datetime__wheels {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ui-datetime__colon {
  font-size: 20px;
  font-weight: 600;
  color: var(--muted);
}

.ui-datetime__phone-readback {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
}

@media (width <= 900px) {
  .ui-datetime__body {
    grid-template-columns: minmax(0, 1fr);
  }

  .ui-datetime__time {
    border-top: 1px solid var(--line);
    border-left: 0;
  }
}
</style>
