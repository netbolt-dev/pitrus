<script setup lang="ts">
// Who deletes the backups older than the kept duration (architecture, section 6), saved alone once the storage
// exists; before, the storage's first save takes this choice. A change that lets Pitrus delete more than the settings
// saved is shown first, then confirmed by typing the bucket's name (docs/adr/0035). Under the duration, the delay before
// what is deleted from a database has left its backups, then the databases kept for less, which their page sets
// (docs/adr/0063).
import { computed, onMounted, ref, watch } from "vue";

import {
  api,
  type ErrorCode,
  type Retention,
  type RetentionMode,
  type RetentionPreview,
  type Settings,
} from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import {
  type RadioOption,
  UiButton,
  UiNumberField,
  UiProperties,
  UiProperty,
  UiRadioGroup,
  UiSection,
} from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { refresh } from "../../session.js";
import ErasureDelay from "../ErasureDelay.vue";
import ErrorMessage from "../ErrorMessage.vue";
import { daysText, erasedText, folderNames } from "../retention.js";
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

const status = ref<Retention>();
const margins = computed(() => (choice.value === "keep_everything" ? undefined : status.value?.margins[choice.value]));
/** The databases with a kept duration of their own, as saved. */
const keptForLess = computed(() => {
  const read = status.value;
  if (read === undefined) return [];
  const nameOf = folderNames(read);
  return read.databases.flatMap((database) => {
    const { ownKeepDays, keepDays, erasedAfterDays } = database;
    if (ownKeepDays === null) return [];
    const kept = daysText(keepDays ?? ownKeepDays, t);
    const text = keepDays === null ? kept : `${kept}, ${erasedText(erasedAfterDays, t)}`;
    return [{ key: database.database, name: nameOf(database), text }];
  });
});

/** The delay and the list only add to the section: without them, the choice is made as before. */
async function loadRetention(): Promise<void> {
  status.value = await api.retention().catch(() => status.value);
}
onMounted(loadRetention);
watch(() => JSON.stringify(props.settings.storage), loadRetention);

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
      <ErasureDelay v-if="choice !== 'keep_everything'" :keep-days="days" :margins="margins" />
      <div v-if="keptForLess.length > 0" class="stack-sm" data-testid="kept-for-less">
        <strong class="small">{{ t("settings.keptForLess") }}</strong>
        <UiProperties>
          <UiProperty v-for="database in keptForLess" :key="database.key" :label="database.name">
            {{ database.text }}
          </UiProperty>
        </UiProperties>
        <p class="subtle small">
          <template v-if="choice === 'keep_everything'">{{ t("settings.keptForLessWaits") }}</template>
          <template v-else>{{ t("settings.keptForLessHint") }}</template>
        </p>
      </div>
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
