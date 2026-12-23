<script setup lang="ts">
// Date range. Rule: presets first; the exact range is typed. The chosen preset stays shown by its name, not by its
// dates. The screen turns a preset into times, in UTC. Patterns: Datadog, Amplitude, Grafana.
import type { DateValue } from "@internationalized/date";
import {
  DateRangeFieldInput,
  DateRangeFieldRoot,
  ListboxContent,
  ListboxItem,
  ListboxRoot,
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
} from "reka-ui";
import { computed, ref, shallowRef, useId } from "vue";

import { useTexts } from "../i18n/index.js";
import UiButton from "./UiButton.vue";
import type { RangeChoice } from "./types.js";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ label: string; presets: { value: string; label: string }[] }>();
const model = defineModel<RangeChoice>({ required: true });
const { t, locale } = useTexts();
const id = useId();
const open = ref(false);
const typed = shallowRef<{ start: DateValue | undefined; end: DateValue | undefined }>({
  start: undefined,
  end: undefined,
});

const shown = computed(() => {
  const choice = model.value;
  if ("preset" in choice) {
    return props.presets.find((preset) => preset.value === choice.preset)?.label ?? choice.preset;
  }
  // The days of the range are calendar days, read here as midnights in UTC: formatted in UTC, they stay the same days
  // whatever the time zone of the browser.
  const format = new Intl.DateTimeFormat(locale.value, { dateStyle: "medium", timeZone: "UTC" });
  return format.formatRange(choice.start.toDate("UTC"), choice.end.toDate("UTC"));
});

function pickPreset(value: unknown): void {
  if (typeof value === "string") {
    model.value = { preset: value };
    open.value = false;
  }
}

function apply(): void {
  const { start, end } = typed.value;
  if (start !== undefined && end !== undefined) {
    model.value = { start, end };
    open.value = false;
  }
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger class="ui-button ui-button--secondary ui-button--sm">
      <UiIcon name="calendar" :size="14" />
      <span class="visually-hidden">{{ label }}</span>
      {{ shown }}
      <UiIcon name="chevronDown" :size="12" class="subtle" />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent align="start" :side-offset="6" class="ui-floating ui-range" :aria-label="label">
        <ListboxRoot
          :model-value="'preset' in model ? model.preset : null"
          class="ui-range__presets"
          @update:model-value="pickPreset"
        >
          <ListboxContent :aria-label="label">
            <ListboxItem v-for="preset in presets" :key="preset.value" :value="preset.value" class="ui-option">
              {{ preset.label }}
            </ListboxItem>
          </ListboxContent>
        </ListboxRoot>
        <form class="ui-range__custom" @submit.prevent="apply">
          <span :id="`${id}-custom`" class="ui-field__label">{{ t("kit.rangeCustom") }}</span>
          <DateRangeFieldRoot
            v-slot="{ segments }"
            :model-value="typed"
            class="ui-range__fields mono"
            :aria-labelledby="`${id}-custom`"
            @update:model-value="(range) => (typed = { start: range.start, end: range.end })"
          >
            <span class="ui-range__part">
              <span class="muted">{{ t("kit.rangeFrom") }}</span>
              <span class="ui-datefield">
                <template v-for="item in segments.start" :key="item.part">
                  <DateRangeFieldInput
                    :part="item.part"
                    type="start"
                    :class="item.part === 'literal' ? 'ui-segment--literal' : 'ui-segment'"
                  >
                    {{ item.value }}
                  </DateRangeFieldInput>
                </template>
              </span>
            </span>
            <span class="ui-range__part">
              <span class="muted">{{ t("kit.rangeTo") }}</span>
              <span class="ui-datefield">
                <template v-for="item in segments.end" :key="item.part">
                  <DateRangeFieldInput
                    :part="item.part"
                    type="end"
                    :class="item.part === 'literal' ? 'ui-segment--literal' : 'ui-segment'"
                  >
                    {{ item.value }}
                  </DateRangeFieldInput>
                </template>
              </span>
            </span>
          </DateRangeFieldRoot>
          <UiButton type="submit" size="sm" :disabled="!typed.start || !typed.end">{{ t("kit.rangeApply") }}</UiButton>
        </form>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style>
.ui-range {
  display: grid;
  grid-template-columns: minmax(160px, auto) auto;
  gap: 12px;
  padding: 8px;
}

.ui-range__presets {
  border-right: 1px solid var(--line);
  padding-right: 8px;
}

.ui-range__custom {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 4px;
}

.ui-range__fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}

.ui-range__part {
  display: grid;
  grid-template-columns: 32px auto;
  align-items: center;
  gap: 8px;
}
</style>
