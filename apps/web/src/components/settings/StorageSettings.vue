<script setup lang="ts">
// The storage of the backups (architecture, section 6). The secret access key is read from its input and never kept
// in Vue's state; the server never sends it back. Who deletes old backups has its own section, saved apart once the
// storage exists: the first save takes the choice made there. A change of the place while Pitrus deletes would delete
// what the current settings keep: it is shown first, then confirmed by typing the bucket's name (docs/adr/0035).
import { computed, ref, useTemplateRef } from "vue";

import { api, type ErrorCode, type RetentionMode, type RetentionPreview, type Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, UiButton, UiSection } from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { refresh } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import { type StoragePlace, storagePlace } from "./places.js";
import RetentionConfirmDialog from "./RetentionConfirmDialog.vue";
import StorageFields from "./StorageFields.vue";
import { storageLabels } from "./labels.js";

const props = defineProps<{
  settings: Settings;
  /** The choice of who deletes old backups, saved with the storage the first time only. */
  retention: { retention: RetentionMode; keepDays: number };
}>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const current = props.settings.storage;
const form = ref<StoragePlace>(storagePlace(current));
/** What the change would delete beyond the current settings, while its confirmation is open. */
const preview = ref<RetentionPreview>();
const confirming = ref(false);
const secret = useTemplateRef<FieldApi>("secret");
const busy = ref(false);
const error = ref<ErrorCode>();
const saved = ref(false);
/** The label of each field, by its name in the request: a refused request names the field. */
const fields = computed(() => storageLabels(t));
/** The choice saved with the storage: the one saved already, or the one made in its section the first time. */
const retention = computed(() =>
  current ? { retention: current.retention, keepDays: current.keepDays } : props.retention,
);

async function save(deletionConfirmation?: string[]): Promise<void> {
  busy.value = true;
  error.value = undefined;
  saved.value = false;
  try {
    // Whether the change asks for the typed confirmation is the server's to say, from the settings alone: only a
    // change that lets Pitrus delete can.
    if (deletionConfirmation === undefined && retention.value.retention === "pitrus_deletes") {
      const proposed = await api.previewRetention({
        ...retention.value,
        endpoint: form.value.endpoint,
        region: form.value.region,
        pathStyle: form.value.pathStyle,
        bucket: form.value.bucket,
        prefix: form.value.prefix,
      });
      // Nothing to type when no database would lose backups: the 24 hours before any deletion still hold.
      if (proposed.confirmation.length > 0) {
        preview.value = proposed;
        confirming.value = true;
        return;
      }
    }
    const secretAccessKey = secret.value?.read() ?? "";
    await api.setStorage(
      {
        ...form.value,
        ...retention.value,
        ...(secretAccessKey === "" ? {} : { secretAccessKey }),
        ...(deletionConfirmation === undefined ? {} : { deletionConfirmation }),
      },
      await confirmation("storage"),
    );
    secret.value?.clear();
    confirming.value = false;
    saved.value = true;
    await refresh();
    emit("changed");
  } catch (failure) {
    error.value = errorCode(failure);
    confirming.value = false;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiSection id="storage" :title="t('settings.storageTitle')" :description="t('settings.storageIntro')">
    <form class="form" @submit.prevent="save()">
      <StorageFields ref="secret" v-model="form" :kept="props.settings.storage !== null" />
      <ErrorMessage :code="error" :fields="fields" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy && !confirming">{{
          t("settings.saveStorage")
        }}</UiButton>
        <span v-if="saved" class="subtle small" role="status">{{ t("settings.saved") }}</span>
      </div>
    </form>
    <RetentionConfirmDialog
      v-model:open="confirming"
      :preview="preview"
      :busy="busy"
      @confirm="(names) => save(names)"
    />
  </UiSection>
</template>
