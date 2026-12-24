<script setup lang="ts">
// Where the first visit stands (docs/adr/0054): the account, the rescue file, then the settings. An invited
// administrator joins an installation already set up: their account, then their recovery codes.
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import { UiJourney } from "../kit/index.js";

const props = withDefaults(defineProps<{ current: number; guest?: boolean }>(), { guest: false });
const { t } = useTexts();
const steps = computed(() => [
  t("firstVisit.account"),
  ...(props.guest ? [t("firstVisit.recoveryCodes")] : [t("firstVisit.rescueFile"), t("firstVisit.settings")]),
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
