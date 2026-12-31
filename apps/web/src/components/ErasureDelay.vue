<script setup lang="ts">
// The delay a kept duration makes, under the field it is typed in (docs/adr/0063): after how many days at most what is
// deleted from the database has left its backups. It follows the value as it is typed, from the margins the server
// reads in the rules it gives. Nothing until they are read, or while the field is empty.
import { computed } from "vue";

import type { ErasureMargins } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { UiText } from "../kit/index.js";
import { daysText, erasedAfter } from "./retention.js";

const props = defineProps<{ keepDays: number | undefined; margins: ErasureMargins | null | undefined }>();
const { t } = useTexts();
const days = computed(() =>
  props.keepDays === undefined || props.margins === undefined ? undefined : erasedAfter(props.keepDays, props.margins),
);
</script>

<template>
  <p v-if="days !== undefined" class="small erasure" aria-live="polite" data-testid="erasure-delay">
    <template v-if="days === null">{{ t("retention.erasedNever") }}</template>
    <UiText v-else text="retention.erasedAfter">
      <template #days
        ><strong>{{ daysText(days, t) }}</strong></template
      >
    </UiText>
  </p>
</template>

<style scoped>
.erasure {
  margin: 0;
  color: var(--muted);
}

.erasure strong {
  color: var(--text);
}
</style>
