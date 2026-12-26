<script setup lang="ts">
// Whether a step of the first visit, or what a page suggests next, has to be done (docs/adr/0057): said in a word, in
// the same shape everywhere it stands. `advised`: not mandatory, but better done.
import { useTexts } from "../../i18n/index.js";

defineProps<{ optional?: boolean; advised?: boolean }>();
const { t } = useTexts();
</script>

<template>
  <span :class="['kind', { 'kind--optional': optional, 'kind--advised': advised }]">{{
    optional ? t("visit.optional") : advised ? t("visit.account.advised") : t("visit.mandatory")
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

.kind--advised {
  border-color: var(--accent);
  background: transparent;
  color: var(--accent-text);
}
</style>
