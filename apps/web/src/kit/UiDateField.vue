<script setup lang="ts">
// Date. Rule: the date can always be typed, part by part, with the arrows up and down on a part; the calendar helps
// when the date is near and bounded, never alone. Days outside the bounds are greyed in the calendar, and a date typed
// outside them is refused: the field says so, and the value stays empty. A part erased empties the value. The value
// follows the bounds as they move, and the screen: a date it gives outside the bounds is shown and refused, and an
// empty value empties the field.
// Patterns: GOV.UK Dates, NN/g Date input, WAI-ARIA APG Date Picker Dialog.
import type { DateValue } from "@internationalized/date";
import { DateFieldInput, DateFieldRoot, PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
import { computed, ref, shallowRef, useId, watch } from "vue";

import { useTexts } from "../i18n/index.js";
import { formatDay, outsideBounds } from "./time.js";
import UiCalendar from "./UiCalendar.vue";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    label: string;
    hint?: string | undefined;
    error?: string | undefined;
    minValue?: DateValue | undefined;
    maxValue?: DateValue | undefined;
  }>(),
  { hint: undefined, error: undefined, minValue: undefined, maxValue: undefined },
);
const model = defineModel<DateValue | undefined>();
const { t, locale } = useTexts();
const id = useId();
const open = ref(false);
// What the field shows, which may be a date the value refuses. Shallow: the date classes keep private fields.
const typed = shallowRef<DateValue | undefined>(model.value);
const refused = computed(() => outsideBounds(typed.value, props.minValue, props.maxValue));
// The value: the date shown, while it lies inside the bounds as they are now.
const accepted = computed(() => (refused.value ? undefined : typed.value));
const same = (a: DateValue | undefined, b: DateValue | undefined) => a?.toString() === b?.toString();

watch(
  accepted,
  (value) => {
    if (!same(value, model.value)) {
      model.value = value;
    }
  },
  { immediate: true },
);
// A value the screen sets is shown, then accepted or refused like a typed one.
watch(model, (value) => {
  if (!same(value, accepted.value)) {
    typed.value = value;
  }
});
const shownError = computed(() => {
  if (props.error) {
    return props.error;
  }
  if (!refused.value) {
    return undefined;
  }
  const bound = (value: DateValue | undefined) => (value ? formatDay(value, locale.value) : "");
  return props.minValue && props.maxValue
    ? t("kit.dayBetween", { start: bound(props.minValue), end: bound(props.maxValue) })
    : props.minValue
      ? t("kit.dayFrom", { start: bound(props.minValue) })
      : t("kit.dayUntil", { end: bound(props.maxValue) });
});

function update(value: DateValue | undefined): void {
  typed.value = value;
}

function pick(value: DateValue | undefined): void {
  update(value);
  open.value = false;
}
</script>

<template>
  <div class="ui-field">
    <span :id="`${id}-label`" class="ui-field__label">{{ label }}</span>
    <div class="ui-datefield">
      <DateFieldRoot
        v-slot="{ segments }"
        :model-value="typed ?? null"
        class="ui-datefield__segments mono"
        :aria-labelledby="`${id}-label`"
        :aria-describedby="shownError || hint ? `${id}-hint` : undefined"
        :aria-invalid="shownError ? 'true' : undefined"
        @update:model-value="update"
      >
        <template v-for="item in segments" :key="item.part">
          <DateFieldInput v-if="item.part === 'literal'" :part="item.part" class="ui-segment--literal">
            {{ item.value }}
          </DateFieldInput>
          <DateFieldInput v-else :part="item.part" class="ui-segment">{{ item.value }}</DateFieldInput>
        </template>
      </DateFieldRoot>
      <PopoverRoot v-model:open="open">
        <PopoverTrigger class="ui-icon-button ui-icon-button--sm" :aria-label="t('kit.openCalendar')">
          <UiIcon name="calendar" :size="14" />
        </PopoverTrigger>
        <PopoverPortal>
          <PopoverContent align="end" :side-offset="6" class="ui-floating ui-datefield__popup">
            <UiCalendar
              :model-value="typed"
              :min-value="props.minValue"
              :max-value="props.maxValue"
              initial-focus
              @update:model-value="pick"
            />
          </PopoverContent>
        </PopoverPortal>
      </PopoverRoot>
    </div>
    <span v-if="shownError" :id="`${id}-hint`" class="ui-field__error">{{ shownError }}</span>
    <span v-else-if="hint" :id="`${id}-hint`" class="ui-field__hint">{{ hint }}</span>
  </div>
</template>

<style>
.ui-datefield {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: max-content;
  height: 36px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
}

.ui-datefield:has([aria-invalid="true"]) {
  border-color: var(--err);
}

.ui-datefield__segments {
  display: inline-flex;
  align-items: center;
  font-size: 13px;
}

/* At least 24 pixels a side, the smallest target of WCAG 2.2 (2.5.8). */
.ui-segment {
  display: inline-block;
  min-width: 24px;
  min-height: 24px;
  line-height: 22px;
  text-align: center;
  padding: 1px 2px;
  border-radius: var(--radius-sm);
  outline: none;
}

.ui-segment:focus {
  background: var(--accent);
  color: var(--on-accent);
}

/* An empty part reads as a hint of what to type, at the contrast of any text. */
.ui-segment[data-placeholder] {
  color: var(--muted);
}

.ui-segment--literal {
  color: var(--subtle);
}

.ui-datefield__popup {
  padding: 12px;
}
</style>
