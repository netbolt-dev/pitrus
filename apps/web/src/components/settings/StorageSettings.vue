<script setup lang="ts">
// The storage of the backups (architecture, section 6). The secret access key is read from its input and never kept
// in Vue's state; the server never sends it back. Who deletes old backups has its own section, saved apart once the
// storage exists: the first save takes the choice made there. A change of the place while Pitrus deletes would delete
// what the current settings keep: it is shown first, then confirmed by typing the bucket's name (docs/adr/0035).
import { computed, reactive, ref, useTemplateRef } from "vue";

import {
  api,
  type ErrorCode,
  type RetentionMode,
  type RetentionPreview,
  type Settings,
  type StorageSettings,
} from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type FieldApi, UiButton, UiCheckbox, UiSecretField, UiSection, UiTextField } from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { refresh } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import RetentionConfirmDialog from "./RetentionConfirmDialog.vue";

const props = defineProps<{
  settings: Settings;
  /** The choice of who deletes old backups, saved with the storage the first time only. */
  retention: { retention: RetentionMode; keepDays: number };
}>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const current = props.settings.storage;
type Place = Omit<StorageSettings, "retention" | "keepDays">;
const form = reactive<{ -readonly [K in keyof Place]: Place[K] }>({
  endpoint: current?.endpoint ?? "",
  region: current?.region ?? "us-east-1",
  bucket: current?.bucket ?? "",
  prefix: current?.prefix ?? "pitrus",
  pathStyle: current?.pathStyle ?? true,
  accessKeyId: current?.accessKeyId ?? "",
});
/** What the change would delete beyond the current settings, while its confirmation is open. */
const preview = ref<RetentionPreview>();
const confirming = ref(false);
const secret = useTemplateRef<FieldApi>("secret");
const busy = ref(false);
const error = ref<ErrorCode>();
const saved = ref(false);
/** The label of each field, by its name in the request: a refused request names the field. */
const fields = computed(() => ({
  endpoint: t("settings.endpoint"),
  region: t("settings.region"),
  bucket: t("settings.bucket"),
  prefix: t("settings.prefix"),
  accessKeyId: t("settings.accessKeyId"),
  secretAccessKey: t("settings.secretAccessKey"),
  keepDays: t("settings.keepDays"),
}));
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
        endpoint: form.endpoint,
        region: form.region,
        pathStyle: form.pathStyle,
        bucket: form.bucket,
        prefix: form.prefix,
      });
      // Nothing to type when no database would lose backups: the 24 hours before any deletion still hold.
      if (proposed.confirmation.length > 0) {
        preview.value = proposed;
        confirming.value = true;
        return;
      }
    }
    const secretAccessKey = secret.value?.read().trim() ?? "";
    await api.setStorage(
      {
        ...form,
        ...retention.value,
        ...(secretAccessKey === "" ? {} : { secretAccessKey }),
        ...(deletionConfirmation === undefined ? {} : { deletionConfirmation }),
      },
      await confirmation(),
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
      <UiTextField v-model="form.endpoint" :label="t('settings.endpoint')" type="url" inputmode="url" mono required />
      <div class="form-grid">
        <UiTextField v-model="form.region" :label="t('settings.region')" mono required />
        <UiTextField v-model="form.bucket" :label="t('settings.bucket')" mono required />
      </div>
      <UiTextField v-model="form.prefix" :label="t('settings.prefix')" mono required />
      <UiCheckbox v-model="form.pathStyle" :label="t('settings.pathStyle')" />
      <UiTextField v-model="form.accessKeyId" :label="t('settings.accessKeyId')" autocomplete="off" mono required />
      <UiSecretField
        ref="secret"
        :label="t('settings.secretAccessKey')"
        :hint="props.settings.storage ? t('settings.secretSet') : undefined"
        :kept="props.settings.storage !== null"
        :required="!props.settings.storage"
        mono
      />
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
