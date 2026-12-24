<script setup lang="ts">
// A strip of days, on a phone: the short weekday over the number, oldest at the left, the latest shown first. Rule:
// on a narrow screen only, where a month (UiCalendar) has no room, for a day among those of a window; the day can
// still be typed. A day that cannot be chosen is greyed; one marked (a gap takes some of its minutes) carries a dot,
// and says so in words to assistive technologies. Patterns: Apple Calendar week strip, Material Date picker.
import { nextTick, onMounted, useTemplateRef, watch } from "vue";

import type { StripDay } from "./types.js";

const props = defineProps<{ label: string; days: StripDay[]; markLabel?: string | undefined }>();
const model = defineModel<string | undefined>();
const strip = useTemplateRef<HTMLElement>("strip");

/** Scrolls the chosen day into view, at the end of the strip when it is the latest; none chosen, the latest. */
function reveal(): void {
  void nextTick(() => {
    const chosen = strip.value?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? strip.value?.lastElementChild;
    chosen?.scrollIntoView({ inline: "nearest", block: "nearest" });
  });
}

onMounted(reveal);
watch(model, reveal);
defineExpose({ days: () => props.days.length });
</script>

<template>
  <div ref="strip" class="ui-day-strip" role="group" :aria-label="label">
    <button
      v-for="day in days"
      :key="day.key"
      type="button"
      class="ui-day-strip__day"
      :aria-pressed="model === day.key"
      :disabled="day.disabled"
      @click="model = day.key"
    >
      <span class="ui-day-strip__weekday" aria-hidden="true">{{ day.weekday }}</span>
      <span class="ui-day-strip__number mono" aria-hidden="true">{{ day.day }}</span>
      <span class="visually-hidden"
        >{{ day.label }}<template v-if="day.marked && markLabel">, {{ markLabel }}</template></span
      >
      <span v-if="day.marked" class="ui-day-strip__mark" aria-hidden="true" />
    </button>
  </div>
</template>

<style>
.ui-day-strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}

.ui-day-strip__day {
  position: relative;
  display: flex;
  flex: 0 0 40px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 40px;
  height: 56px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text);
  cursor: pointer;
}

.ui-day-strip__weekday {
  font-size: 11px;
  color: var(--muted);
}

.ui-day-strip__number {
  font-size: 16px;
  font-weight: 600;
}

.ui-day-strip__day[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}

.ui-day-strip__day[aria-pressed="true"] .ui-day-strip__weekday {
  color: var(--on-accent);
}

.ui-day-strip__day:disabled {
  border-color: var(--line);
  color: color-mix(in srgb, var(--subtle) 55%, transparent);
  cursor: default;
}

.ui-day-strip__mark {
  position: absolute;
  bottom: 4px;
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: var(--warn);
}

.ui-day-strip__day[aria-pressed="true"] .ui-day-strip__mark {
  background: var(--on-accent);
}
</style>
