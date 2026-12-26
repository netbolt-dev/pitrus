<script setup lang="ts">
// Whether a step of the first visit, or what it suggests next, has to be done (docs/adr/0057): said in a word, in the
// same shape everywhere it stands.
import { useTexts } from "../../i18n/index.js";

defineProps<{ optional?: boolean }>();
const { t } = useTexts();
</script>

<template>
  <span :class="['kind', { 'kind--optional': optional }]">{{
    optional ? t("visit.optional") : t("visit.mandatory")
  }}</span>
</template>

<style scoped>
.kind {
  display: inline-block;
  padding: 1px 10px;
  border: 1px solid var(--text);
  border-radius: 999px;
  background: var(--text);
  color: var(--bg);
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  white-space: nowrap;
}

.kind--optional {
  border: 1px dashed var(--subtle);
  background: transparent;
  color: var(--muted);
}
</style>
