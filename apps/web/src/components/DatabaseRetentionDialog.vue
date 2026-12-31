<script setup lang="ts">
// The dialog that gives a database a kept duration of its own, shorter than the general one, or none (docs/adr/0063),
// open while `v-model` holds the database. Under the duration, the delay before what is deleted from the database has
// left its backups. A shorter duration first shows what would no longer be restorable; the name of the database is
// typed only when Pitrus deletes, as for the general duration (docs/adr/0035). With the bucket's rules, saving changes
// nothing in the bucket: the last step says so, and leads to the rules to set. `changed` tells the page to read its
// list again.
import { computed, ref, watch } from "vue";

import { api, type DatabaseSummary, type ErrorCode, type Retention, type RetentionPreview } from "../api.js";
import { useTexts } from "../i18n/index.js";
import {
  type RadioOption,
  UiBanner,
  UiButton,
  UiDialog,
  UiNumberField,
  UiProperties,
  UiProperty,
  UiRadioGroup,
} from "../kit/index.js";
import { confirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import DatabasePlace from "./DatabasePlace.vue";
import ErasureDelay from "./ErasureDelay.vue";
import ErrorMessage from "./ErrorMessage.vue";
import { daysText, erasedAfter, erasedText } from "./retention.js";
import RetentionLoss from "./RetentionLoss.vue";
import RetentionConfirmDialog from "./settings/RetentionConfirmDialog.vue";

const props = defineProps<{ retention: Retention | undefined }>();
/** The database whose dialog is open; none closes it. */
const database = defineModel<DatabaseSummary | undefined>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useTexts();

type Choice = "general" | "own";
const step = ref<"choice" | "loss" | "rules">("choice");
const choice = ref<Choice>("general");
const days = ref<number>();
const preview = ref<RetentionPreview>();
const typing = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();

const name = computed(() => database.value?.name ?? "");
const general = computed(() => props.retention?.keepDays ?? 0);
const shown = computed(() => props.retention?.databases.find((entry) => entry.database === database.value?.id));
const margins = computed(() => shown.value?.margins ?? null);
const rules = computed(() => props.retention?.mode === "lifecycle_rules");
/** The duration asked: null for the general one, undefined while the field is empty. */
const asked = computed(() => (choice.value === "general" ? null : days.value));
const ready = computed(() => asked.value !== undefined && asked.value !== shown.value?.ownKeepDays);
/** Whether the database would be kept for less than it is. */
const shorter = computed(() => (asked.value ?? general.value) < (shown.value?.keepDays ?? general.value));

const description = computed(() => (step.value === "choice" ? t("ownRetention.intro") : undefined));
const lossText = computed(() => (rules.value ? t("ownRetention.lossRules") : t("ownRetention.loss")));
const backLabel = computed(() => (step.value === "loss" ? t("ownRetention.back") : t("kit.cancel")));
const nextLabel = computed(() => (shorter.value ? t("ownRetention.seeLoss") : t("ownRetention.save")));

const options = computed<RadioOption<Choice>[]>(() => [
  {
    value: "general",
    label: t("ownRetention.general"),
    hint: t("ownRetention.generalHint", {
      days: daysText(general.value, t),
      erased: erasedText(erasedAfter(general.value, margins.value), t),
    }),
  },
  { value: "own", label: t("ownRetention.shorter"), hint: t("ownRetention.shorterHint") },
]);

// Each opening starts from what the database has, and no error of an earlier one.
watch(database, (now) => {
  if (now === undefined) return;
  const own = shown.value?.ownKeepDays ?? null;
  step.value = "choice";
  choice.value = own === null ? "general" : "own";
  days.value = own ?? undefined;
  preview.value = undefined;
  typing.value = false;
  error.value = undefined;
});

async function next(): Promise<void> {
  const id = database.value?.id;
  if (id === undefined || !ready.value || busy.value) return;
  if (!shorter.value) return save();
  busy.value = true;
  error.value = undefined;
  try {
    const proposed = await api.previewDatabaseRetention(id, asked.value ?? null);
    preview.value = proposed;
    if (proposed.confirmation.length > 0) typing.value = true;
    else if (!proposed.known || proposed.databases.length > 0) step.value = "loss";
    else await write(id);
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function save(deletionConfirmation?: string[]): Promise<void> {
  const id = database.value?.id;
  if (id === undefined || busy.value) return;
  busy.value = true;
  error.value = undefined;
  try {
    await write(id, deletionConfirmation);
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    typing.value = false;
    busy.value = false;
  }
}

async function write(id: string, deletionConfirmation?: string[]): Promise<void> {
  await api.setDatabaseRetention(
    id,
    { keepDays: asked.value ?? null, ...(deletionConfirmation === undefined ? {} : { deletionConfirmation }) },
    await confirmation("retention"),
  );
  typing.value = false;
  if (rules.value) step.value = "rules";
  else database.value = undefined;
  emit("changed");
}
</script>

<template>
  <UiDialog
    :open="database !== undefined && !typing"
    :title="t('ownRetention.title', { name })"
    :description="description"
    @update:open="(value) => (database = value ? database : undefined)"
  >
    <div class="stack" data-testid="own-retention">
      <template v-if="step === 'choice'">
        <UiProperties v-if="database">
          <UiProperty :label="t('databases.place')">
            <DatabasePlace :place="database.place" :host="database.host" />
          </UiProperty>
        </UiProperties>
        <UiRadioGroup v-model="choice" :label="t('settings.keepDays')" :options="options" variant="cards" hide-label />
        <template v-if="choice === 'own'">
          <UiNumberField
            v-model="days"
            :label="t('settings.keepDays')"
            :unit="t('settings.keepDaysUnit')"
            :hint="t('ownRetention.daysHint', { days: daysText(general, t) })"
            :min="1"
            :max="Math.max(1, general - 1)"
          />
          <ErasureDelay :keep-days="days" :margins="margins" />
        </template>
        <p v-if="rules" class="subtle small">{{ t("ownRetention.rulesToSet") }}</p>
      </template>
      <template v-else-if="step === 'loss'">
        <p>{{ lossText }}</p>
        <RetentionLoss :preview="preview" :unknown="t('ownRetention.lossUnknown')" />
      </template>
      <UiBanner v-else data-testid="rules-to-set">{{ t("ownRetention.rulesNow") }}</UiBanner>
      <ErrorMessage :code="error" />
    </div>
    <template #actions>
      <template v-if="step === 'rules'">
        <UiButton variant="ghost" @click="database = undefined">{{ t("kit.close") }}</UiButton>
        <UiButton variant="primary" :to="{ name: 'settings', hash: '#retention' }">
          {{ t("ownRetention.seeRules") }}
        </UiButton>
      </template>
      <template v-else>
        <UiButton
          variant="ghost"
          :disabled="busy"
          @click="step === 'loss' ? (step = 'choice') : (database = undefined)"
        >
          {{ backLabel }}
        </UiButton>
        <UiButton v-if="step === 'loss'" variant="primary" :loading="busy" data-testid="save-retention" @click="save()">
          {{ t("ownRetention.save") }}
        </UiButton>
        <UiButton
          v-else
          variant="primary"
          :disabled="!ready"
          :loading="busy"
          data-testid="next-retention"
          @click="next"
        >
          {{ nextLabel }}
        </UiButton>
      </template>
    </template>
  </UiDialog>
  <RetentionConfirmDialog v-model:open="typing" :preview="preview" :busy="busy" @confirm="(names) => save(names)" />
</template>
