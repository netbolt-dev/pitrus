<script setup lang="ts">
// An account the backups are closed to (docs/adr/0057): it came back with a code alone, or joined by an invitation. The
// rescue file opens them here; or another administrator does, once they checked the fingerprint shown. When Pitrus no
// longer keeps the key of the backups, giving the file may have it kept again: proposed to whoever is alone, since no
// team then chose otherwise.
import { computed, ref, useTemplateRef } from "vue";

import type { ErrorCode, KeysOverview } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FileDropApi, UiButton, UiCheckbox, UiFileDrop, UiSection } from "../../kit/index.js";
import { openBackupsWithFile } from "../../keys/recovery.js";
import { errorCode } from "../../passkeys.js";
import { state } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";

const props = defineProps<{ keys: KeysOverview }>();
const emit = defineEmits<{ opened: [] }>();
const { t } = useTexts();
const file = useTemplateRef<FileDropApi>("file");
const received = ref(false);
const notKept = computed(() => props.keys.masterKey?.kept === false);
const keepAgain = ref(
  !props.keys.administrators.some(({ id, keyConfirmed }) => keyConfirmed && id !== state.session?.account.id),
);
const busy = ref(false);
const error = ref<ErrorCode>();

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await openBackupsWithFile((await file.value?.read()) ?? "", notKept.value && keepAgain.value);
    file.value?.clear();
    emit("opened");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSection :title="t('security.openWithFile')" :description="t('security.openWithFileText')">
    <form class="form" data-testid="open-with-file" @submit.prevent="submit">
      <UiFileDrop
        ref="file"
        :label="t('recover.file.name')"
        accept=".txt,text/plain"
        @change="(given) => (received = given !== undefined)"
      />
      <UiCheckbox
        v-if="notKept"
        v-model="keepAgain"
        :label="t('security.keepAgain')"
        :hint="t('security.keepAgainHint')"
      />
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy" :disabled="!received">
          {{ t("security.openWithFileAction") }}
        </UiButton>
      </div>
    </form>
    <slot />
  </UiSection>
</template>
