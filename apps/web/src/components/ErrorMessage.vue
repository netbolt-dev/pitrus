<script setup lang="ts">
import { computed } from "vue";

import { busyProcedure, type ErrorCode, heldFor, refusedField, spentConfirmation } from "../api.js";
import { useTexts } from "../i18n/index.js";

// `fields`: the label of each field of the form, by its name in the request, so that a request refused names the
// field the server refused.
const props = defineProps<{ code: ErrorCode | undefined; fields?: Readonly<Record<string, string>> }>();
const { t, locale } = useTexts();

/** The wait of a name held back, rounded up: whoever comes back then may try again. */
const wait = computed(() => {
  if (props.code !== "sign_in_held" || heldFor.value === undefined) return undefined;
  const [unit, count] = heldFor.value < 60 ? ["second", heldFor.value] : ["minute", Math.ceil(heldFor.value / 60)];
  const time = new Intl.NumberFormat(locale.value, { style: "unit", unit, unitDisplay: "long" }).format(count);
  return t("errors.retryIn", { time });
});

const field = computed(() =>
  props.code === "invalid_request" && refusedField.value !== undefined ? props.fields?.[refusedField.value] : undefined,
);
</script>

<template>
  <p v-if="code" class="ui-field__error" role="alert">
    {{ field === undefined ? t(`errors.${code}`) : t("errors.invalidField", { field }) }}
    <template v-if="wait !== undefined">{{ wait }}</template>
    <template v-if="spentConfirmation === code && code !== 'confirmation_required'">
      {{ t("errors.confirmationSpent") }}
    </template>
    <RouterLink
      v-if="code === 'agent_busy' && busyProcedure !== undefined"
      :to="{ name: 'procedure', params: { id: busyProcedure } }"
      data-testid="busy-procedure"
      >{{ t("errors.toBusyProcedure") }}</RouterLink
    >
  </p>
</template>
