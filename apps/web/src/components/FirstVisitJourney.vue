<script setup lang="ts">
// Where the first visit stands: the account, the recovery codes, the keys, then the master key. An invited
// administrator joins an installation whose master key exists: three steps.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import { UiJourney } from "../kit/index.js";

const props = withDefaults(defineProps<{ current: number; guest?: boolean }>(), { guest: false });
const { t } = useTexts();
const steps = computed(() => [
  t("firstVisit.account"),
  t("firstVisit.recoveryCodes"),
  t("firstVisit.keys"),
  ...(props.guest ? [] : [t("firstVisit.masterKey")]),
]);
</script>

<template>
  <UiJourney :label="t('firstVisit.label')" :steps="steps" :current="current" class="first-visit" />
</template>

<style scoped>
.first-visit {
  margin-bottom: 24px;
}
</style>
