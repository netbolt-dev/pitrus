<script setup lang="ts">
// The dialog that renames a protected database on the platform (docs/adr/0056), open while `v-model` holds it: the new
// name in a field that starts with the one it has, and the database's place, since another may have the same name. It
// says when the name changed (`renamed`), for the page to read its lists again.
import { computed, ref, watch } from "vue";

import { api, type DatabaseSummary, type ErrorCode } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { handOverSealedPlatformKey } from "../keys/flows.js";
import { withKeys } from "../keys/handover.js";
import { lightConfirmation, unlockKeys } from "../keys/unlock.js";
import { UiButton, UiDialog, UiProperties, UiProperty, UiTextField } from "../kit/index.js";
import { errorCode } from "../passkeys.js";
import DatabasePlace from "./DatabasePlace.vue";
import ErrorMessage from "./ErrorMessage.vue";

const props = defineProps<{
  platformName: string;
  /** Whether Pitrus keeps the platform's key sealed, which a passkey opens. */
  sealed: boolean;
  /** Whether the server lacks the platform's key, as the page saw it. */
  keyNeeded: boolean;
}>();
/** The database whose dialog is open; none closes it. */
const database = defineModel<DatabaseSummary | undefined>();
const emit = defineEmits<{ renamed: [] }>();
const { t } = useTexts();
/** The most characters the server takes. */
const LONGEST = 100;
const name = ref("");
const busy = ref(false);
const error = ref<ErrorCode>();
const former = computed(() => database.value?.name ?? "");
const ready = computed(() => name.value.trim() !== "" && name.value.trim() !== former.value);

// Each opening starts from the name the database has, and no error of an earlier one.
watch(database, (shown) => {
  if (shown !== undefined) {
    name.value = shown.name;
    error.value = undefined;
  }
});

/** Renames it. The server lacking the sealed key, one gesture opens it and confirms the rename. */
async function send(id: string, to: string): Promise<void> {
  const rename = (confirmation: string | undefined) =>
    withKeys((token) => api.renameDatabase(id, to, token), { confirmation });
  if (!props.sealed || !props.keyNeeded) {
    try {
      await rename(await lightConfirmation());
      return;
    } catch (failure) {
      // Held when the page was read, forgotten since: the person opens it now.
      if (!props.sealed || errorCode(failure) !== "platform_key_needed") throw failure;
    }
  }
  const keys = await unlockKeys();
  await handOverSealedPlatformKey(keys);
  await rename(keys.confirmation);
}

async function rename(): Promise<void> {
  const shown = database.value;
  if (shown === undefined || !ready.value || busy.value) return;
  busy.value = true;
  error.value = undefined;
  try {
    await send(shown.id, name.value.trim());
    database.value = undefined;
    emit("renamed");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog
    :open="database !== undefined"
    :title="t('databases.renameTitle', { name: former })"
    :description="t('databases.renameIntro', { platform: platformName })"
    @update:open="(value) => (database = value ? database : undefined)"
  >
    <div class="stack-sm">
      <UiProperties v-if="database">
        <UiProperty :label="t('databases.place')">
          <DatabasePlace :place="database.place" :host="database.host" />
        </UiProperty>
      </UiProperties>
      <UiTextField
        v-model="name"
        :label="t('databases.renameLabel')"
        autocomplete="off"
        :maxlength="LONGEST"
        data-testid="new-name"
        @keydown.enter.prevent="rename"
      />
      <ErrorMessage :code="error" />
    </div>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="database = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton variant="primary" :disabled="!ready" :loading="busy" data-testid="rename" @click="rename">
        {{ t("databases.renameConfirm") }}
      </UiButton>
    </template>
  </UiDialog>
</template>
