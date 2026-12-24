<script setup lang="ts">
// The recovery codes of an invited administrator, the last step of their visit. Those of the first administrator go
// into the rescue file (views/RescueFileView.vue).
import { ref } from "vue";

import { useTexts } from "../i18n/index.js";
import { UiButton, UiCheckbox } from "../kit/index.js";
import FirstVisitJourney from "./FirstVisitJourney.vue";
import RecoveryCodeList from "./RecoveryCodeList.vue";

defineProps<{ codes: readonly string[] }>();
const emit = defineEmits<{ done: [] }>();
const { t } = useTexts();
const saved = ref(false);
</script>

<template>
  <section class="stack" aria-labelledby="recovery-codes-title">
    <FirstVisitJourney :current="1" guest />
    <div class="stack-sm">
      <h1 id="recovery-codes-title">{{ t("recoveryCodes.title") }}</h1>
      <p class="lead">{{ t("recoveryCodes.intro") }}</p>
    </div>
    <RecoveryCodeList :codes="codes" />
    <UiCheckbox v-model="saved" :label="t('recoveryCodes.confirm')" />
    <UiButton variant="primary" :disabled="!saved" class="wide" @click="emit('done')">
      {{ t("recoveryCodes.continue") }}
    </UiButton>
  </section>
</template>

<style scoped>
.wide {
  width: 100%;
  justify-content: center;
}
</style>
