<script setup lang="ts">
// The protection of an account (docs/adr/0057): that of its least protected way in, and why it is worth that.
import { computed } from "vue";

import type { WaysIn } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiLevel } from "../../kit/index.js";
import { waysOf, WAYS } from "../visit/ways.js";

const props = defineProps<{ ways: WaysIn }>();
const { t } = useTexts();
const TEXTS = {
  passkey: "security.veryStrongText",
  totp: "security.strongText",
  password: "security.weakText",
} as const;
const own = computed(() => waysOf(props.ways));
const weakest = computed(() => own.value.at(-1) ?? "passkey");
</script>

<template>
  <div class="stack-sm" data-testid="protection">
    <UiLevel :label="t('security.protection')" :word="t(WAYS[weakest].strength)" :level="WAYS[weakest].level" />
    <p class="small muted">
      <template v-if="own.length > 1">{{ t("security.strongestLost", { way: t(WAYS[weakest].name) }) }}</template>
      {{ t(TEXTS[weakest]) }}
    </p>
  </div>
</template>
