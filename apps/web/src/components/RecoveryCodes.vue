<script setup lang="ts">
// The recovery codes of a new account, the second step of the first visit: kept, then the visit goes on.
import { ref } from "vue";

import { useTexts } from "../i18n/index.js";
import { UiButton, UiCheckbox } from "../kit/index.js";
import FirstVisitJourney from "./FirstVisitJourney.vue";
import RecoveryCodeList from "./RecoveryCodeList.vue";

withDefaults(defineProps<{ codes: string[]; guest?: boolean }>(), { guest: false });
const emit = defineEmits<{ done: [] }>();
const { t } = useTexts();
const saved = ref(false);
</script>

<template>
  <section class="stack" aria-labelledby="recovery-codes-title">
    <FirstVisitJourney :current="1" :guest="guest" />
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
