<script setup lang="ts">
// How often Pitrus asks for the keys (docs/adr/0054). The change is always confirmed by a passkey; at the simple level
// this browser remembers the keys from then on. "Lock now" closes the session, and forgets the keys with it.
import { computed, ref, watch } from "vue";

import type { ErrorCode, KeyOpening, Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton, UiSection } from "../../kit/index.js";
import { changeKeyOpening } from "../../keys/flows.js";
import { errorCode } from "../../passkeys.js";
import { refresh } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import KeyOpeningFields from "./KeyOpeningFields.vue";

const props = defineProps<{ settings: Settings }>();
const emit = defineEmits<{ changed: []; lock: [] }>();
const { t } = useTexts();
const choice = ref<KeyOpening>(props.settings.keyOpening);
const busy = ref(false);
const error = ref<ErrorCode>();
const saved = ref(false);
const simple = computed(() => props.settings.keyOpening.level === "simple");

watch(
  () => props.settings.keyOpening,
  (value) => {
    choice.value = value;
  },
);

async function save(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  saved.value = false;
  try {
    await changeKeyOpening(choice.value);
    saved.value = true;
    await refresh();
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSection id="key-opening" :title="t('keyOpening.title')" :description="t('keyOpening.intro')">
    <form class="form" @submit.prevent="save">
      <KeyOpeningFields v-model="choice" />
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("keyOpening.save") }}</UiButton>
        <UiButton v-if="simple" variant="ghost" :disabled="busy" @click="emit('lock')">{{
          t("keyOpening.lockNow")
        }}</UiButton>
        <span v-if="saved" class="subtle small" role="status">{{ t("settings.saved") }}</span>
      </div>
    </form>
  </UiSection>
</template>
