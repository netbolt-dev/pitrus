<script setup lang="ts">
// The examples of the dates and times of the kit.
import { CalendarDate, type DateValue, getLocalTimeZone, Time, today } from "@internationalized/date";
import { computed, ref, shallowRef } from "vue";

import {
  formatDuration,
  type RangeChoice,
  type RangeItem,
  type StripDay,
  UiButton,
  UiCalendar,
  UiDateField,
  UiDateRange,
  UiDateTimePicker,
  UiDayStrip,
  UiProperties,
  UiProperty,
  UiRangeList,
  UiRelativeTime,
  UiTimeField,
  UiWheel,
  type WheelOption,
} from "../kit/index.js";
import { useTexts } from "../i18n/index.js";
import type { PageId } from "./pages.js";
import { useGalleryTexts } from "./texts.js";

defineProps<{ page: PageId }>();
const { t } = useGalleryTexts();
const { locale } = useTexts();

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const now = Date.now();
const ago = (milliseconds: number) => new Date(now - milliseconds).toISOString();
const TIMES = [ago(10_000), ago(12 * MINUTE), ago(DAY + 3 * 60 * MINUTE), ago(3 * DAY), ago(16 * DAY)];

const zone = getLocalTimeZone();
const last = today(zone);
// The first day the date fields accept: a ref, since the bounds of a screen may move.
const first = shallowRef(last.subtract({ days: 30 }));
const day = shallowRef<DateValue | undefined>(last.subtract({ days: 2 }));
const outside = shallowRef<DateValue | undefined>(last.subtract({ days: 45 }));
const time = shallowRef<Time | undefined>(new Time(14, 32));
const range = shallowRef<RangeChoice>({ preset: "last24Hours" });
const custom = shallowRef<RangeChoice>({ start: new CalendarDate(2026, 12, 1), end: new CalendarDate(2026, 12, 15) });
const presets = computed(() => [
  { value: "lastHour", label: t("demo.lastHour") },
  { value: "last24Hours", label: t("demo.last24Hours") },
  { value: "last7Days", label: t("demo.last7Days") },
  { value: "last30Days", label: t("demo.last30Days") },
]);
const windowStart = ref(ago(7 * DAY));
const windowEnd = ref(ago(10_000));

function grow(): void {
  windowEnd.value = new Date(new Date(windowEnd.value).getTime() + 2 * DAY).toISOString();
}

function advance(): void {
  windowStart.value = new Date(new Date(windowEnd.value).getTime() - 60 * MINUTE).toISOString();
}
const point = ref<string | undefined>(ago(2 * 60 * MINUTE));
/** The time zone of the picker: the browser's, or Paris on the night its clock goes back, from 3:00 to 2:00. */
const pointZone = ref<string | undefined>();

function clockGoesBack(): void {
  pointZone.value = "Europe/Paris";
  windowStart.value = "2026-10-24T20:00:00.000Z";
  windowEnd.value = "2026-10-25T06:00:00.000Z";
  // 2:30 in Paris, its first pass, in summer time.
  point.value = "2026-10-25T00:30:00.000Z";
}

function clockGoesForward(): void {
  pointZone.value = "Europe/Paris";
  windowStart.value = "2026-03-28T20:00:00.000Z";
  windowEnd.value = "2026-03-29T06:00:00.000Z";
  // 1:30 in Paris, in winter time: the next hour, from 2:00 to 3:00, does not exist that night.
  point.value = "2026-03-29T00:30:00.000Z";
}

// A gap of twelve minutes, from 45 to 33 minutes ago, while the window holds it.
const GAP = { start: now - 45 * MINUTE, end: now - 33 * MINUTE };
/** Why nothing came in since the end of the window: set while the agent is silent. */
const missing = ref<string | undefined>();
const ranges = computed(() => {
  const start = Date.parse(windowStart.value);
  const end = Date.parse(windowEnd.value);
  const iso = (at: number) => new Date(at).toISOString();
  return start < GAP.start && GAP.end < end
    ? [
        { start: windowStart.value, end: iso(GAP.start) },
        { start: iso(GAP.end), end: windowEnd.value },
      ]
    : [{ start: windowStart.value, end: windowEnd.value }];
});
const shortcuts = computed(() => [
  { label: t("demo.ago5"), ago: 5 * MINUTE },
  { label: t("demo.ago60"), ago: 60 * MINUTE },
  { label: t("demo.yesterday"), ago: DAY },
]);

function silent(): void {
  windowEnd.value = ago(20 * MINUTE);
  missing.value = t("demo.silentReason");
}

// The month: the window of the last 9 days, its third day without a backup, the day before yesterday with a gap.
const month = shallowRef<DateValue | undefined>(last);
const isUnavailable = (candidate: DateValue) =>
  candidate.compare(last.subtract({ days: 9 })) < 0 ||
  candidate.compare(last) > 0 ||
  candidate.compare(last.subtract({ days: 6 })) === 0;
const isMarked = (candidate: DateValue) => candidate.compare(last.subtract({ days: 2 })) === 0;

// The ranges of a window: restorable, a gap, restorable up to now.
const clock = (at: number) =>
  new Intl.DateTimeFormat(locale.value, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
const rangeItems = computed<RangeItem[]>(() => [
  {
    key: "a",
    text: `${clock(now - 7 * DAY)} – ${clock(GAP.start)}`,
    duration: formatDuration(GAP.start - (now - 7 * DAY), locale.value),
    tone: "ok",
  },
  {
    key: "b",
    text: `${clock(GAP.start)} – ${clock(GAP.end)}`,
    duration: formatDuration(GAP.end - GAP.start, locale.value),
    tone: "gap",
    note: t("demo.gapNote"),
  },
  {
    key: "c",
    text: `${clock(GAP.end)} – ${clock(now)}`,
    duration: formatDuration(now - GAP.end, locale.value),
    tone: "ok",
  },
]);

// The strip: the last 8 days, one without a backup, one with a gap.
const stripDays = computed<StripDay[]>(() =>
  Array.from({ length: 8 }, (_, index) => {
    const at = last.subtract({ days: 7 - index });
    const date = at.toDate("UTC");
    return {
      key: at.toString(),
      weekday: new Intl.DateTimeFormat(locale.value, { weekday: "short", timeZone: "UTC" }).format(date),
      day: String(at.day),
      label: new Intl.DateTimeFormat(locale.value, { dateStyle: "full", timeZone: "UTC" }).format(date),
      disabled: index === 2,
      marked: index === 5,
    };
  }),
);
const stripDay = ref<string | undefined>(last.toString());

// The wheels: the hours of a day, the minutes of an hour, a gap from 42 to 53 greyed; each on a value at one end, which
// stops in the frame as any other.
const two = (count: number) => String(count).padStart(2, "0");
const wheelHours: WheelOption[] = Array.from({ length: 24 }, (_, hour) => ({
  key: String(hour),
  label: two(hour),
  marked: hour === 16,
}));
const wheelMinutes: WheelOption[] = Array.from({ length: 60 }, (_, minute) => ({
  key: String(minute),
  label: two(minute),
  disabled: minute > 42 && minute < 53,
}));
const wheelHour = ref<string | undefined>("0");
const wheelMinute = ref<string | undefined>("59");

function widen(): void {
  first.value = last.subtract({ days: 60 });
}
</script>

<template>
  <div class="demo">
    <UiProperties v-if="page === 'relativeTime'">
      <UiProperty v-for="instant in TIMES" :key="instant" :label="t('demo.lastBackup')">
        <UiRelativeTime :time="instant" />
      </UiProperty>
    </UiProperties>

    <template v-else-if="page === 'dateField'">
      <UiDateField
        v-model="day"
        :label="t('demo.day')"
        :hint="t('demo.dayHint')"
        :min-value="first"
        :max-value="last"
      />
      <p class="mono subtle small" data-testid="day-value">{{ day?.toString() }}</p>
      <UiDateField v-model="outside" :label="t('demo.earlierDay')" :min-value="first" :max-value="last" />
      <p class="mono subtle small" data-testid="earlier-day-value">{{ outside?.toString() }}</p>
      <div class="demo-row">
        <UiButton size="sm" @click="widen">{{ t("demo.boundsWiden") }}</UiButton>
        <UiButton size="sm" @click="outside = undefined">{{ t("demo.clearDay") }}</UiButton>
      </div>
    </template>

    <template v-else-if="page === 'timeField'">
      <UiTimeField v-model="time" :label="t('demo.time')" />
      <p class="mono subtle small" data-testid="time-value">{{ time?.toString() }}</p>
    </template>

    <div v-else-if="page === 'dateRange'" class="demo-row">
      <UiDateRange v-model="range" :label="t('demo.period')" :presets="presets" />
      <UiDateRange v-model="custom" :label="t('demo.customPeriod')" :presets="presets" />
    </div>

    <template v-else-if="page === 'dateTimePicker'">
      <UiDateTimePicker
        v-model="point"
        :label="t('demo.restorePoint')"
        :day-label="t('demo.day')"
        :time-label="t('demo.time')"
        :ranges="ranges"
        :missing="missing"
        :shortcuts="shortcuts"
        :prompt="t('demo.choosePoint')"
        :zone="pointZone"
      />
      <p class="mono subtle small" data-testid="point-value">{{ point }}</p>
      <div class="demo-row">
        <UiButton size="sm" @click="grow">{{ t("demo.windowGrows") }}</UiButton>
        <UiButton size="sm" @click="advance">{{ t("demo.retentionAdvances") }}</UiButton>
        <UiButton size="sm" @click="point = windowEnd">{{ t("demo.latestPoint") }}</UiButton>
        <UiButton size="sm" @click="point = undefined">{{ t("demo.clearPoint") }}</UiButton>
        <UiButton size="sm" @click="clockGoesBack">{{ t("demo.clockGoesBack") }}</UiButton>
        <UiButton size="sm" @click="clockGoesForward">{{ t("demo.clockGoesForward") }}</UiButton>
        <UiButton size="sm" @click="silent">{{ t("demo.silentNow") }}</UiButton>
      </div>
    </template>

    <template v-else-if="page === 'calendar'">
      <div class="demo-month">
        <UiCalendar
          v-model="month"
          :min-value="last.subtract({ days: 9 })"
          :max-value="last"
          :is-unavailable="isUnavailable"
          :is-marked="isMarked"
          :mark-label="t('demo.stripMarked')"
          fill
        />
      </div>
      <p class="mono subtle small" data-testid="month-value">{{ month?.toString() }}</p>
    </template>

    <UiRangeList v-else-if="page === 'rangeList'" :label="t('demo.rangesLabel')" :items="rangeItems" />

    <div v-else-if="page === 'dayStrip'" class="demo-phone">
      <UiDayStrip v-model="stripDay" :label="t('demo.day')" :days="stripDays" :mark-label="t('demo.stripMarked')" />
      <p class="mono subtle small" data-testid="strip-value">{{ stripDay }}</p>
    </div>

    <div v-else-if="page === 'wheel'" class="demo-phone">
      <div class="demo-row demo-wheels">
        <UiWheel v-model="wheelHour" :label="t('demo.hour')" :options="wheelHours" />
        <UiWheel v-model="wheelMinute" :label="t('demo.minute')" :options="wheelMinutes" />
      </div>
      <p class="mono subtle small" data-testid="wheel-value">{{ wheelHour }}:{{ wheelMinute }}</p>
    </div>
  </div>
</template>

<style>
.demo-month {
  max-width: 360px;
}

.demo-wheels {
  flex-wrap: nowrap;
  padding: 16px 0;
}
</style>
