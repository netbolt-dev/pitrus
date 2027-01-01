<script setup lang="ts">
// The confirmation of a change that lets Pitrus delete more than the settings saved (docs/adr/0035, amended on
// 21/12/2026): what it would delete, database by database, then the name of each database that would lose backups,
// each typed; or, when Pitrus cannot tell which, the path of the installation in the bucket. The names come from the
// server, which checks them again. Shared by the storage, the choice of who deletes old backups, and the kept duration
// of a database's own.
import type { RetentionPreview } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiConfirmDialog } from "../../kit/index.js";
import RetentionLoss from "../RetentionLoss.vue";

defineProps<{ preview: RetentionPreview | undefined; busy: boolean }>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ confirm: [names: string[]] }>();
const { t } = useTexts();
</script>

<template>
  <UiConfirmDialog
    v-model:open="open"
    :title="t('settings.retentionConfirmTitle')"
    :description="t('settings.retentionConfirmIntro')"
    :names="preview?.confirmation ?? []"
    :confirm-label="t('settings.retentionConfirm')"
    :busy="busy"
    @confirm="(_typed, all) => emit('confirm', all)"
  >
    <RetentionLoss class="lost" :preview="preview" :unknown="t('settings.retentionConfirmUnknown')" />
  </UiConfirmDialog>
</template>

<style scoped>
.lost {
  margin: 0 0 12px;
}
</style>
