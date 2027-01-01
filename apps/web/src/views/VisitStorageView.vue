<script setup lang="ts">
// Where the backups go, second step of the first visit (docs/adr/0057). The server writes a small object there and
// reads it back before it saves anything: a refusal says which field to correct. What few people need waits folded: the
// region, read from the address when it is left empty, the folder and the time kept. The secret key is read from its
// field and never kept in Vue's state. Coming back to it, an unchanged form goes on without a request.
import { computed, onMounted, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { api, type ErasureMargins, type ErrorCode, type StorageSettings } from "../api.js";
import ErasureDelay from "../components/ErasureDelay.vue";
import ErrorMessage from "../components/ErrorMessage.vue";
import { type FieldCodes, useFieldErrors } from "../components/field-errors.js";
import { type StoragePlace, storagePlace } from "../components/settings/places.js";
import { regionOf } from "../components/settings/region.js";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import {
  type FieldApi,
  UiBanner,
  UiButton,
  UiDisclosure,
  UiNumberField,
  UiSecretField,
  UiSpinner,
  UiTextField,
} from "../kit/index.js";
import { confirmation, lightConfirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const secret = useTemplateRef<FieldApi>("secret");
/** What is saved already, `null` the first time; undefined until the server said. */
const saved = ref<StorageSettings | null>();
const form = ref<StoragePlace>(storagePlace(null));
const keepDays = ref<number | undefined>(30);
/** What makes the delay of a kept duration, under its field (docs/adr/0063). */
const margins = ref<ErasureMargins | null>();
const advanced = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();

const CODES: FieldCodes = {
  storage_address_refused: "endpoint",
  storage_unreachable: "endpoint",
  outbound_address_refused: "endpoint",
  outbound_address_in_clear: "endpoint",
  storage_region_refused: "region",
  storage_bucket_refused: "bucket",
  storage_key_refused: "secretAccessKey",
  storage_read_refused: "secretAccessKey",
};
const { under, field, general } = useFieldErrors(error, CODES, () => ({
  endpoint: t("visit.storage.endpoint"),
  region: t("settings.region"),
  bucket: t("visit.storage.bucket"),
  prefix: t("visit.storage.prefix"),
  accessKeyId: t("visit.storage.accessKeyId"),
  secretAccessKey: t("visit.storage.secretAccessKey"),
  keepDays: t("visit.storage.keepDays"),
}));
/** The fields folded away: an error of theirs unfolds them. */
const ADVANCED = new Set(["region", "prefix", "keepDays"]);

const facts = computed(() => [
  { title: t("visit.purpose"), text: t("visit.storage.purposeText") },
  { title: t("visit.when"), text: t("visit.storage.whenText") },
  { title: t("visit.without"), text: t("visit.storage.withoutText") },
  { title: t("visit.storage.checks"), text: t("visit.storage.checksText") },
]);

onMounted(async () => {
  try {
    const [{ storage }, retention] = await Promise.all([
      api.settings(),
      // The delay only adds to the field: without it, the storage is entered as before.
      api.retention().catch(() => undefined),
    ]);
    const mode = storage?.retention ?? "lifecycle_rules";
    margins.value = mode === "keep_everything" ? undefined : retention?.margins[mode];
    form.value = { ...storagePlace(storage), region: storage?.region ?? "" };
    keepDays.value = storage?.keepDays ?? 30;
    saved.value = storage;
  } catch (failure) {
    error.value = errorCode(failure);
  }
});

/** The storage as it is sent, with what the empty fields stand for. */
function proposed(): StorageSettings {
  const { endpoint, region, bucket, prefix, pathStyle, accessKeyId } = form.value;
  return {
    endpoint: endpoint.trim(),
    region: region.trim() === "" ? regionOf(endpoint) : region.trim(),
    bucket: bucket.trim(),
    prefix: prefix.trim() === "" ? "pitrus" : prefix.trim(),
    pathStyle,
    accessKeyId: accessKeyId.trim(),
    retention: saved.value?.retention ?? "lifecycle_rules",
    keepDays: keepDays.value ?? 30,
  };
}

function unchanged(storage: StorageSettings): boolean {
  const before = saved.value;
  return (
    before !== null &&
    before !== undefined &&
    (Object.keys(storage) as (keyof StorageSettings)[]).every((name) => storage[name] === before[name])
  );
}

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const storage = proposed();
    const secretAccessKey = secret.value?.read().trim() ?? "";
    if (secretAccessKey !== "" || !unchanged(storage)) {
      await api.setStorage(
        { ...storage, ...(secretAccessKey === "" ? {} : { secretAccessKey }) },
        await (saved.value === null ? lightConfirmation : confirmation)("storage"),
      );
      secret.value?.clear();
      await refresh();
    }
    await router.push({ name: "visit-platform" });
  } catch (failure) {
    error.value = errorCode(failure);
    if (field.value !== undefined && ADVANCED.has(field.value)) advanced.value = true;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VisitPage
    :current="2"
    kind="mandatory"
    :title="t('visit.storage.title')"
    :lead="t('visit.storage.lead')"
    :facts="facts"
  >
    <form v-if="saved !== undefined" class="form" data-testid="visit-storage" @submit.prevent="submit">
      <UiTextField
        v-model="form.endpoint"
        :label="t('visit.storage.endpoint')"
        :hint="t('visit.storage.endpointHint')"
        :error="under('endpoint')"
        type="url"
        inputmode="url"
        mono
        required
      />
      <UiTextField
        v-model="form.bucket"
        :label="t('visit.storage.bucket')"
        :hint="t('visit.storage.bucketHint')"
        :error="under('bucket')"
        autocomplete="off"
        mono
        required
      />
      <div class="form-grid">
        <UiTextField
          v-model="form.accessKeyId"
          :label="t('visit.storage.accessKeyId')"
          :error="under('accessKeyId')"
          autocomplete="off"
          mono
          required
        />
        <UiSecretField
          ref="secret"
          :label="t('visit.storage.secretAccessKey')"
          :error="under('secretAccessKey')"
          :kept="saved !== null"
          :required="saved === null"
          mono
        />
      </div>
      <UiDisclosure v-model:open="advanced" :label="t('visit.storage.advanced')">
        <div class="form">
          <UiTextField
            v-model="form.region"
            :label="t('settings.region')"
            :hint="t('visit.storage.regionHint')"
            :error="under('region')"
            autocomplete="off"
            mono
          />
          <UiTextField
            v-model="form.prefix"
            :label="t('visit.storage.prefix')"
            :hint="t('visit.storage.prefixHint')"
            :error="under('prefix')"
            autocomplete="off"
            mono
          />
          <UiNumberField
            v-model="keepDays"
            :label="t('visit.storage.keepDays')"
            :unit="t('settings.keepDaysUnit')"
            :hint="t('visit.storage.keepDaysHint')"
            :error="under('keepDays')"
            :min="1"
            :max="3650"
          />
          <ErasureDelay :keep-days="keepDays" :margins="margins" />
        </div>
      </UiDisclosure>
      <UiBanner>{{ t("visit.storage.outside") }}</UiBanner>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("visit.check") }}</UiButton>
      </div>
    </form>
    <ErrorMessage v-else-if="error" :code="error" />
    <UiSpinner v-else :label="t('app.loading')" />
  </VisitPage>
</template>
