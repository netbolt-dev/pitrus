<script setup lang="ts">
// Time. Rule: a field to type in ("1432", or the arrows up and down on the hour or the minute), and under it two
// columns, hours and minutes, always shown, for the mouse. No dial (made for touch), no list in steps of 15 minutes
// (made for appointments). A 24-hour clock in every language, as every time of the interface (time.ts). A part erased
// empties the value. The screen may give the columns' values: an hour or a minute that cannot be chosen is greyed and
// skipped by the keyboard, one marked carries a dot (a gap takes some of its minutes), and on the day a clock changes
// the hours are 23, or 25 with the repeated one twice, told apart by their keys (`hour` gives the key chosen).
// `invalid` marks a time typed that cannot be chosen: the field and the value in its column turn red. On a phone,
// `columns` off and `large` on: wheels (UiWheel) take the columns' place. Patterns: React Aria TimeField, Ant Design
// TimePicker.
import { Time } from "@internationalized/date";
import { ListboxContent, ListboxItem, ListboxRoot, TimeFieldInput, TimeFieldRoot } from "reka-ui";
import { computed, nextTick, onMounted, useId, useTemplateRef, watch } from "vue";

import { useTexts } from "../i18n/index.js";
import type { TimeOption } from "./types.js";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    hint?: string | undefined;
    hideLabel?: boolean;
    hours?: TimeOption[] | undefined;
    minutes?: TimeOption[] | undefined;
    /** The key of the hour shown as chosen, when two hours of the day carry the same number. */
    hourKey?: string | undefined;
    invalid?: boolean;
    columns?: boolean;
    large?: boolean;
  }>(),
  { hint: undefined, hours: undefined, minutes: undefined, hourKey: undefined, columns: true },
);
const model = defineModel<Time | undefined>();
const emit = defineEmits<{ hour: [key: string] }>();
const { t } = useTexts();
const id = useId();
const two = (value: number) => String(value).padStart(2, "0");
const plain = (count: number): TimeOption[] =>
  Array.from({ length: count }, (_, value) => ({ key: String(value), value, label: two(value) }));
const hourOptions = computed(() => props.hours ?? plain(24));
const minuteOptions = computed(() => props.minutes ?? plain(60));
const chosenHour = computed(() =>
  model.value === undefined
    ? undefined
    : (props.hourKey ?? hourOptions.value.find((option) => option.value === model.value?.hour)?.key),
);
const chosenMinute = computed(() =>
  model.value === undefined
    ? undefined
    : minuteOptions.value.find((option) => option.value === model.value?.minute)?.key,
);

function pickHour(key: unknown): void {
  const option = hourOptions.value.find((candidate) => candidate.key === key);
  if (option !== undefined) {
    model.value = new Time(option.value, model.value?.minute ?? 0);
    emit("hour", option.key);
  }
}

function pickMinute(key: unknown): void {
  const option = minuteOptions.value.find((candidate) => candidate.key === key);
  if (option !== undefined) {
    model.value = new Time(model.value?.hour ?? 0, option.value);
  }
}

const hourList = useTemplateRef<HTMLElement>("hourList");
const minuteList = useTemplateRef<HTMLElement>("minuteList");

/** Scrolls a column so that its chosen value sits in its middle, as on a wheel. */
function centre(list: HTMLElement | null): void {
  const chosen = list?.querySelector<HTMLElement>("[data-chosen]");
  if (list && chosen) {
    list.scrollTop = chosen.offsetTop - list.clientHeight / 2 + chosen.offsetHeight / 2;
  }
}

function centreBoth(): void {
  void nextTick(() => {
    centre(hourList.value);
    centre(minuteList.value);
  });
}

onMounted(centreBoth);
watch([chosenHour, chosenMinute, hourOptions], centreBoth);
</script>

<template>
  <div :class="['ui-field', 'ui-time-field', { 'ui-time-field--large': large }]">
    <span :id="`${id}-label`" :class="['ui-field__label', { 'visually-hidden': hideLabel }]">{{ label }}</span>
    <div :class="['ui-datefield', 'ui-time-field__field', { 'ui-time-field__field--invalid': invalid }]">
      <UiIcon v-if="!large" name="clock" :size="14" class="subtle" />
      <TimeFieldRoot
        v-slot="{ segments }"
        :model-value="model ?? null"
        class="ui-datefield__segments mono"
        granularity="minute"
        :hour-cycle="24"
        :aria-labelledby="`${id}-label`"
        :aria-describedby="hint ? `${id}-hint` : undefined"
        :aria-invalid="invalid ? 'true' : undefined"
        @update:model-value="(value) => (model = value as Time | undefined)"
      >
        <template v-for="item in segments" :key="item.part">
          <TimeFieldInput v-if="item.part === 'literal'" :part="item.part" class="ui-segment--literal">
            {{ item.value }}
          </TimeFieldInput>
          <TimeFieldInput v-else :part="item.part" class="ui-segment">{{ item.value }}</TimeFieldInput>
        </template>
      </TimeFieldRoot>
      <span v-if="!large" class="ui-time-field__format" aria-hidden="true">{{ t("kit.timeFormat") }}</span>
    </div>
    <div v-if="columns" class="ui-time-columns">
      <ListboxRoot
        :model-value="chosenHour ?? null"
        class="ui-time-column"
        keep-focus-on-value-change
        @update:model-value="pickHour"
      >
        <div ref="hourList" class="ui-time-column__scroll">
          <ListboxContent class="ui-time-column__list" :aria-label="t('kit.hours')">
            <ListboxItem
              v-for="option in hourOptions"
              :key="option.key"
              :value="option.key"
              :disabled="option.disabled === true && option.key !== chosenHour"
              :data-chosen="option.key === chosenHour ? '' : undefined"
              :class="[
                'ui-time-column__item',
                'mono',
                { 'ui-time-column__item--wrong': option.key === chosenHour && option.disabled },
              ]"
            >
              {{ option.label }}
              <span v-if="option.description" class="visually-hidden">, {{ option.description }}</span>
              <span v-if="option.marked" class="ui-time-column__mark" aria-hidden="true" />
            </ListboxItem>
          </ListboxContent>
        </div>
      </ListboxRoot>
      <ListboxRoot
        :model-value="chosenMinute ?? null"
        class="ui-time-column"
        keep-focus-on-value-change
        @update:model-value="pickMinute"
      >
        <div ref="minuteList" class="ui-time-column__scroll">
          <ListboxContent class="ui-time-column__list" :aria-label="t('kit.minutes')">
            <ListboxItem
              v-for="option in minuteOptions"
              :key="option.key"
              :value="option.key"
              :disabled="option.disabled === true && option.key !== chosenMinute"
              :data-chosen="option.key === chosenMinute ? '' : undefined"
              :class="[
                'ui-time-column__item',
                'mono',
                { 'ui-time-column__item--wrong': option.key === chosenMinute && (option.disabled || invalid) },
              ]"
            >
              {{ option.label }}
              <span v-if="option.description" class="visually-hidden">, {{ option.description }}</span>
              <span v-if="option.marked" class="ui-time-column__mark" aria-hidden="true" />
            </ListboxItem>
          </ListboxContent>
        </div>
      </ListboxRoot>
    </div>
    <span v-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
  </div>
</template>

<style>
.ui-time-field__field {
  gap: 10px;
  width: 100%;
  padding: 0 12px;
  background: transparent;
}

.ui-time-field__field .ui-datefield__segments {
  flex: 1;
}

.ui-time-field__field--invalid {
  border-color: var(--err);
}

.ui-time-field__format {
  font-size: 12px;
  color: var(--muted);
}

.ui-time-field--large .ui-time-field__field {
  justify-content: center;
  height: 56px;
  border-radius: var(--radius-md);
}

.ui-time-field--large .ui-time-field__field .ui-datefield__segments {
  flex: none;
  font-size: 28px;
  font-weight: 600;
}

.ui-time-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 8px;
}

.ui-time-column__scroll {
  position: relative;
  height: 210px;
  overflow-y: auto;
  scrollbar-width: none;
  border-right: 1px solid var(--line);
  border-left: 1px solid var(--line);
  mask-image: linear-gradient(to bottom, transparent, #000 18%, #000 82%, transparent);
}

.ui-time-column__list {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 90px 4px;
}

.ui-time-column__item {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  height: 30px;
  border-radius: var(--radius);
  font-size: 13px;
  color: var(--muted);
  cursor: pointer;
  outline: none;
}

.ui-time-column__item[data-highlighted],
.ui-time-column__item:hover {
  background: var(--hover);
}

.ui-time-column__item:focus-visible {
  outline: 2px solid var(--accent);
}

.ui-time-column__item[data-state="checked"] {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}

.ui-time-column__item[data-disabled] {
  color: color-mix(in srgb, var(--subtle) 45%, transparent);
  cursor: default;
  background: none;
}

.ui-time-column__item--wrong[data-state="checked"] {
  background: color-mix(in srgb, var(--err) 10%, transparent);
  color: var(--err);
}

.ui-time-column__mark {
  position: absolute;
  right: 12px;
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: var(--warn);
}

.ui-time-column__item[data-state="checked"] .ui-time-column__mark {
  background: var(--on-accent);
}
</style>
