<script setup lang="ts">
// Who deletes the backups older than the kept duration (architecture, section 6), saved alone once the storage
// exists; before, the storage's first save takes this choice. A change that lets Pitrus delete more than the settings
// saved is shown first, then confirmed by typing the bucket's name (docs/adr/0035).
import { computed, ref } from "vue";

import { api, type ErrorCode, type RetentionMode, type RetentionPreview, type Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type RadioOption, UiButton, UiNumberField, UiRadioGroup, UiSection } from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { refresh } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import RetentionConfirmDialog from "./RetentionConfirmDialog.vue";

const props = defineProps<{ settings: Settings }>();
const choice = defineModel<RetentionMode>("retention", { required: true });
const days = defineModel<number>("keepDays", { required: true });
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();
const keepDays = computed<number | undefined>({
  get: () => days.value,
  set: (value) => {
    if (value !== undefined) days.value = value;
  },
});
const preview = ref<RetentionPreview>();
const confirming = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();
const saved = ref(false);
const RETENTIONS: readonly RetentionMode[] = ["lifecycle_rules", "pitrus_deletes", "keep_everything"];
const LABELS = {
  lifecycle_rules: ["settings.retentionLifecycle", "settings.retentionLifecycleHint"],
  pitrus_deletes: ["settings.retentionPitrus", "settings.retentionPitrusHint"],
  keep_everything: ["settings.retentionNone", "settings.retentionNoneHint"],
} as const;
const retentions = computed<RadioOption<RetentionMode>[]>(() =>
  RETENTIONS.map((value) => ({
    value,
    label: t(LABELS[value][0]),
    hint: t(LABELS[value][1]),
    ...(value === "lifecycle_rules" ? { note: t("settings.retentionAdvised") } : {}),
  })),
);

async function save(deletionConfirmation?: string[]): Promise<void> {
  busy.value = true;
  error.value = undefined;
  saved.value = false;
  try {
    const value = { retention: choice.value, keepDays: days.value };
    // Whether the change asks for the typed confirmation is the server's to say, from the settings alone.
    if (deletionConfirmation === undefined && value.retention === "pitrus_deletes") {
      const proposed = await api.previewRetention(value);
      // Nothing to type when no database would lose backups: the 24 hours before any deletion still hold.
      if (proposed.confirmation.length > 0) {
        preview.value = proposed;
        confirming.value = true;
        return;
      }
    }
    await api.setRetention(
      { ...value, ...(deletionConfirmation === undefined ? {} : { deletionConfirmation }) },
      await confirmation("retention"),
    );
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
  <UiSection id="old-copies" :title="t('settings.retentionTitle')" :description="t('settings.retentionIntro')">
    <form class="form" @submit.prevent="save()">
      <UiRadioGroup
        v-model="choice"
        :label="t('settings.retentionTitle')"
        :options="retentions"
        variant="cards"
        hide-label
      />
      <UiNumberField
        v-if="choice !== 'keep_everything'"
        v-model="keepDays"
        :label="t('settings.keepDays')"
        :unit="t('settings.keepDaysUnit')"
        :hint="t('settings.keepDaysHint')"
        :min="1"
        :max="3650"
      />
      <ErrorMessage :code="error" :fields="{ keepDays: t('settings.keepDays') }" />
      <div v-if="props.settings.storage" class="actions">
        <UiButton type="submit" :loading="busy && !confirming">{{ t("settings.saveRetention") }}</UiButton>
        <span v-if="saved" class="subtle small" role="status">{{ t("settings.saved") }}</span>
      </div>
      <p v-else class="subtle small">{{ t("settings.retentionWithStorage") }}</p>
    </form>
    <RetentionConfirmDialog
      v-model:open="confirming"
      :preview="preview"
      :busy="busy"
      @confirm="(names) => save(names)"
    />
  </UiSection>
</template>
