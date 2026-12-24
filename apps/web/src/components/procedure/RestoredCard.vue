<script setup lang="ts">
// The card of a finished restore (docs/adr/0033): the restored database, its name to copy, its original, the minute
// it was restored to in local time and in UTC, its server and until when Pitrus proposes to keep it; that it runs on
// the platform next to the original, where its terminal and its logs are; and the switchovers it offers: the check of
// a copy back, which changes nothing, and the repoint, whose dialog asks first whether the original is stopped.
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

import { api, type RestoredDatabase } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import {
  type MenuAction,
  UiButton,
  UiCard,
  UiCopyValue,
  UiMenu,
  UiProperties,
  UiProperty,
  useNarrow,
} from "../../kit/index.js";
import { errorCode } from "../../passkeys.js";
import DatabasePlace from "../DatabasePlace.vue";
import RepointDialog from "../RepointDialog.vue";
import { useProcedurePage } from "./context.js";
import { longMinute, utcTime } from "./time.js";

const props = defineProps<{ restored: RestoredDatabase }>();
const { t, locale, date, server } = useTexts();
const router = useRouter();
const { error, busy, platform } = useProcedurePage();

const target = computed(() => longMinute(props.restored.target, { t, locale: locale.value }));
const utc = computed(() => t("procedure.targetUtc", { time: utcTime(props.restored.target, locale.value) }));
const reminder = computed(() =>
  t("procedure.openReminder", {
    platform: platform.value ?? t("procedure.platform"),
    database: props.restored.databaseName,
  }),
);

/** The restored database whose repoint dialog is open. */
const repointing = ref<RestoredDatabase>();
const phone = useNarrow();
/**
 * No switchover while one is under way on the copy, or once it is discarded; nor on a phone, where a switchover is
 * left to a computer.
 */
const switchable = computed(
  () => !phone.value && props.restored.switchover === null && props.restored.discard === null,
);
const switchovers = computed<MenuAction[]>(() => [
  {
    label: t("switchover.copyBackInto", { database: props.restored.databaseName }),
    description: t("switchover.copyBackHint"),
    confirms: true,
    select: () => void checkCopyBack(),
  },
  {
    label: t("switchover.repointApplications"),
    description: t("switchover.repointHint"),
    confirms: true,
    select: () => {
      repointing.value = props.restored;
    },
  },
]);

/** Plans the check of a copy back, which changes nothing, and follows it. */
async function checkCopyBack(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const { procedureId } = await api.checkCopyBack(props.restored.id);
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

/** Follows the repoint planned: its page shows the warnings before the name is typed. */
async function followRepoint(procedureId: string): Promise<void> {
  await router.push({ name: "procedure", params: { id: procedureId } });
}
</script>

<template>
  <UiCard :title="t('procedure.restoredDatabase')" data-testid="restored-card">
    <UiCopyValue
      :value="restored.name"
      :label="t('procedure.restoredDatabase')"
      variant="inline"
      class="restored-name"
      data-testid="restored-name"
    />
    <UiProperties>
      <UiProperty :label="t('procedure.original')">
        <DatabasePlace :name="restored.databaseName" :place="restored.databasePlace" :host="restored.databaseHost" />
      </UiProperty>
      <UiProperty :label="t('procedure.target')">
        <span data-testid="restored-target">{{ target }}</span>
        <span class="mono subtle small restored-utc">{{ utc }}</span>
      </UiProperty>
      <UiProperty :label="t('procedure.server')">{{ server(restored.server) }}</UiProperty>
      <UiProperty v-if="restored.keepUntil" :label="t('procedure.keepUntil')">{{
        date(restored.keepUntil)
      }}</UiProperty>
    </UiProperties>
    <p class="subtle">{{ reminder }}</p>
    <template #actions>
      <UiMenu v-if="switchable" :label="t('databases.switchOver')" :items="switchovers" align="start">
        <UiButton icon="swap" :disabled="busy" data-testid="switch-over">{{ t("databases.switchOver") }}</UiButton>
      </UiMenu>
      <UiButton variant="ghost" :to="{ name: 'databases' }">{{ t("procedure.toDatabases") }}</UiButton>
    </template>
  </UiCard>
  <RepointDialog v-model="repointing" @started="followRepoint" />
</template>

<style scoped>
.restored-utc {
  margin-left: 8px;
}
</style>
