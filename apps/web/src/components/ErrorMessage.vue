<script setup lang="ts">
import { computed } from "vue";

import { busyProcedure, type ErrorCode, refusedField, spentConfirmation } from "../api.js";
import { useTexts } from "../i18n/index.js";

// `fields`: the label of each field of the form, by its name in the request, so that a request refused names the
// field the server refused.
const props = defineProps<{ code: ErrorCode | undefined; fields?: Readonly<Record<string, string>> }>();
const { t } = useTexts();

const field = computed(() =>
  props.code === "invalid_request" && refusedField.value !== undefined ? props.fields?.[refusedField.value] : undefined,
);
</script>

<template>
  <p v-if="code" class="ui-field__error" role="alert">
    {{ field === undefined ? t(`errors.${code}`) : t("errors.invalidField", { field }) }}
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
