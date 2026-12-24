<script setup lang="ts">
// How often Pitrus asks for the keys (docs/adr/0054): the level, with what each costs said before the choice, then
// how long this browser remembers them. In the settings, and in the last page of the first visit.
import { computed } from "vue";

import type { KeyOpening, KeyOpeningDuration } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type RadioOption, UiRadioGroup } from "../../kit/index.js";

const model = defineModel<KeyOpening>({ required: true });
const { t } = useTexts();
const DURATIONS = {
  one_hour: "keyOpening.oneHour",
  eight_hours: "keyOpening.eightHours",
  one_day: "keyOpening.oneDay",
  until_sign_out: "keyOpening.untilSignOut",
} as const satisfies Record<KeyOpeningDuration, string>;
const levels = computed<RadioOption<KeyOpening["level"]>[]>(() => [
  {
    value: "simple",
    label: t("keyOpening.simple"),
    note: t("keyOpening.advised"),
    hint: t("keyOpening.simpleHint"),
  },
  { value: "strict", label: t("keyOpening.strict"), hint: t("keyOpening.strictHint") },
]);
const durations = computed<RadioOption<KeyOpeningDuration>[]>(() =>
  (Object.keys(DURATIONS) as KeyOpeningDuration[]).map((value) => ({ value, label: t(DURATIONS[value]) })),
);
const level = computed<KeyOpening["level"]>({
  get: () => model.value.level,
  set: (value) => {
    model.value = value === "strict" ? { level: "strict" } : { level: "simple", duration: "until_sign_out" };
  },
});
const duration = computed<KeyOpeningDuration>({
  get: () => (model.value.level === "simple" ? model.value.duration : "until_sign_out"),
  set: (value) => {
    model.value = { level: "simple", duration: value };
  },
});
const price = computed(() => (level.value === "simple" ? t("keyOpening.simpleRisk") : t("keyOpening.strictPrice")));
</script>

<template>
  <UiRadioGroup v-model="level" :label="t('keyOpening.question')" :options="levels" variant="cards" />
  <UiRadioGroup v-if="level === 'simple'" v-model="duration" :label="t('keyOpening.remembers')" :options="durations" />
  <p class="small muted" data-testid="key-opening-price">{{ price }}</p>
</template>
