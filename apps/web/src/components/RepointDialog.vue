<script setup lang="ts">
// The dialog that plans the repoint of a restored database (docs/adr/0037), open while `v-model` holds the copy: it
// asks first whether the original is stopped, then plans the repoint, which changes nothing yet, and says which
// procedure started (`started`), for the page to follow: the procedure's page shows the warnings before the person
// types the original's name.
import { computed, ref, watch } from "vue";

import { api, type ErrorCode, type RestoredDatabase } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiCheckbox, UiDialog, UiProperties, UiProperty } from "../kit/index.js";
import { withKeys } from "../keys/handover.js";
import { lightConfirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import DatabasePlace from "./DatabasePlace.vue";
import ErrorMessage from "./ErrorMessage.vue";

/** The restored database whose repoint dialog is open; none closes it. */
const copy = defineModel<RestoredDatabase | undefined>();
const emit = defineEmits<{ started: [procedureId: string] }>();
const { t } = useTexts();
/** Whether the original is stopped: it is, unless the person says otherwise. */
const stopOriginal = ref(true);
const busy = ref(false);
const error = ref<ErrorCode>();
const name = computed(() => copy.value?.name ?? "");
const original = computed(() => copy.value?.databaseName ?? "");

// Each opening starts afresh: the original stopped, and no error of an earlier one.
watch(copy, (shown) => {
  if (shown !== undefined) {
    error.value = undefined;
    stopOriginal.value = true;
  }
});

/** Plans the repoint, then says which procedure started. */
async function repoint(): Promise<void> {
  const shown = copy.value;
  if (shown === undefined) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    const { procedureId } = await withKeys((token) => api.repoint(shown.id, stopOriginal.value, token), {
      confirmation: await lightConfirmation(),
    });
    copy.value = undefined;
    emit("started", procedureId);
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog
    :open="copy !== undefined"
    :title="t('switchover.repointTitle', { name })"
    :description="t('switchover.repointIntro', { original })"
    @update:open="(value) => (copy = value ? copy : undefined)"
  >
    <div class="stack-sm">
      <UiProperties v-if="copy">
        <UiProperty :label="t('procedure.original')">
          <DatabasePlace :name="copy.databaseName" :place="copy.databasePlace" :host="copy.databaseHost" />
        </UiProperty>
      </UiProperties>
      <p class="small">{{ t("switchover.repointNothingYet") }}</p>
      <UiCheckbox
        v-model="stopOriginal"
        class="repoint-choice"
        :label="t('switchover.stopOriginal', { name: original })"
        :hint="t('switchover.stopOriginalHint')"
        data-testid="stop-original"
      />
      <ErrorMessage :code="error" />
    </div>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="copy = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton variant="primary" :loading="busy" data-testid="repoint" @click="repoint">
        {{ t("switchover.repointPlan") }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.repoint-choice {
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
</style>
