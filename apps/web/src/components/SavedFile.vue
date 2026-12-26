<script setup lang="ts">
// A file just saved by the browser: its name, and a way to save it again.
import { useTexts } from "../i18n/index.js";
import { UiButton, UiIcon } from "../kit/index.js";

defineProps<{ name: string }>();
const emit = defineEmits<{ again: [] }>();
const { t } = useTexts();
</script>

<template>
  <p class="file" role="status">
    <UiIcon name="check" :size="16" class="file__tick" />
    <span class="mono file__name">{{ name }}</span>
    <UiButton variant="ghost" size="sm" @click="emit('again')">{{ t("rescueFile.downloadAgain") }}</UiButton>
  </p>
</template>

<style scoped>
.file {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
}

.file__tick {
  flex: none;
  color: var(--ok);
}

.file__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
}
</style>
