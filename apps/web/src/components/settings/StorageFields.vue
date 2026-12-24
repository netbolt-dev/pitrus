<script setup lang="ts">
// The place of the backups: an S3-compatible bucket and the key that writes in it. In the settings, and in the last
// page of the first visit, where what rarely changes waits under a disclosure (`folded`). The secret access key is
// read from its input by the form that sends it, and never kept in Vue's state.
import { computed, useTemplateRef } from "vue";

import { useTexts } from "../../i18n/index.js";
import { type FieldApi, UiCheckbox, UiDisclosure, UiSecretField, UiTextField } from "../../kit/index.js";
import type { StoragePlace } from "./places.js";

withDefaults(defineProps<{ kept?: boolean; folded?: boolean }>(), { kept: false, folded: false });
const place = defineModel<StoragePlace>({ required: true });
const { t } = useTexts();
const secret = useTemplateRef<FieldApi>("secret");
/** One field of the place, as the control that edits it takes it. */
function field<K extends keyof StoragePlace>(name: K) {
  return computed<StoragePlace[K]>({
    get: () => place.value[name],
    set: (value) => {
      place.value = { ...place.value, [name]: value };
    },
  });
}
const endpoint = field("endpoint");
const region = field("region");
const bucket = field("bucket");
const prefix = field("prefix");
const pathStyle = field("pathStyle");
const accessKeyId = field("accessKeyId");
defineExpose({
  read: () => secret.value?.read().trim() ?? "",
  clear: () => secret.value?.clear(),
  focus: () => secret.value?.focus(),
} satisfies FieldApi);
</script>

<template>
  <UiTextField v-model="endpoint" :label="t('settings.endpoint')" type="url" inputmode="url" mono required />
  <div class="form-grid">
    <UiTextField v-model="region" :label="t('settings.region')" mono required />
    <UiTextField v-model="bucket" :label="t('settings.bucket')" mono required />
  </div>
  <template v-if="!folded">
    <UiTextField v-model="prefix" :label="t('settings.prefix')" mono required />
    <UiCheckbox v-model="pathStyle" :label="t('settings.pathStyle')" />
  </template>
  <UiTextField v-model="accessKeyId" :label="t('settings.accessKeyId')" autocomplete="off" mono required />
  <UiSecretField
    ref="secret"
    :label="t('settings.secretAccessKey')"
    :hint="kept ? t('settings.secretSet') : undefined"
    :kept="kept"
    :required="!kept"
    mono
  />
  <UiDisclosure v-if="folded" :label="t('firstSettings.storageOptions')">
    <div class="stack-sm">
      <UiTextField v-model="prefix" :label="t('settings.prefix')" mono required />
      <UiCheckbox v-model="pathStyle" :label="t('settings.pathStyle')" />
    </div>
  </UiDisclosure>
</template>
