<script setup lang="ts">
// The 24 hours of one day, under the day a UiDayBar chose: its parts coloured by tone (restorable, a gap, not covered),
// or marks at the times something happened (a backup that succeeded or failed), and the hours below. Rule: the
// detail of a day, never alone: the lines under it say in words what it draws, which assistive technologies read
// instead (`label`). Patterns: Atlassian Statuspage, Grafana state timeline.
import type { DayPart } from "./types.js";

defineProps<{ label: string; parts: DayPart[] }>();

const DAY = 1440;
const HOURS = ["00:00", "06:00", "12:00", "18:00", "24:00"];

function percent(minutes: number): string {
  return `${String(Math.min(100, Math.max(0, (minutes / DAY) * 100)))}%`;
}
</script>

<template>
  <div class="ui-day-band" role="img" :aria-label="label">
    <div class="ui-day-band__track">
      <span
        v-for="part in parts"
        :key="`${part.start}-${part.end ?? 'mark'}-${part.tone}`"
        :class="[part.end === undefined ? 'ui-day-band__mark' : 'ui-day-band__part', `ui-day-band__part--${part.tone}`]"
        :style="{
          left: percent(part.start),
          width: part.end === undefined ? undefined : percent(part.end - part.start),
        }"
      />
    </div>
    <div class="ui-day-band__hours mono" aria-hidden="true">
      <span v-for="hour in HOURS" :key="hour">{{ hour }}</span>
    </div>
  </div>
</template>

<style>
.ui-day-band__track {
  position: relative;
  height: 10px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--raised);
}

.ui-day-band__part,
.ui-day-band__mark {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
}

.ui-day-band__mark {
  width: 3px;
  margin-left: -1px;
}

.ui-day-band__part--ok {
  background: var(--ok);
}

.ui-day-band__part--err {
  background: var(--err);
}

.ui-day-band__part--none {
  background: var(--line-strong);
}

.ui-day-band__hours {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  font-size: 11px;
  line-height: 14px;
  color: var(--muted);
}
</style>
