<script setup lang="ts">
// Relative time. Rule: under a week, relative ("10 s ago", "Sunday 03:00"); beyond, the date. The exact time and the
// UTC time show on hover and on focus, never as the only place of a time the task needs. Patterns: Vercel, GitHub
// relative-time.
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { useTexts } from "../i18n/index.js";
import { exactTime, relativeTime } from "./time.js";
import UiTooltip from "./UiTooltip.vue";

const props = defineProps<{ time: string }>();
const { t, locale } = useTexts();
const now = ref(new Date());
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  timer = setInterval(() => {
    now.value = new Date();
  }, 10_000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
});

const date = computed(() => new Date(props.time));
const shown = computed(() => relativeTime(date.value, { locale: locale.value, now: now.value }));
const exact = computed(() => t("kit.exactTime", exactTime(date.value, { locale: locale.value })));
</script>

<template>
  <UiTooltip :text="exact" mono>
    <time class="ui-time" :datetime="time" tabindex="0">{{ shown }}</time>
  </UiTooltip>
</template>

<style>
/* In words: the typeface of the text, with figures of one width so that a column of times lines up. */
.ui-time {
  font-variant-numeric: tabular-nums;
  border-radius: var(--radius-sm);
  text-decoration: underline dotted var(--line-strong);
  text-underline-offset: 3px;
  cursor: default;
}
</style>
