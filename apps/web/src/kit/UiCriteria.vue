<script setup lang="ts">
// Criteria a value must meet, checked as the person types: a tick once met, a hollow mark until then, the state
// written out for assistive technologies. Rule: under the field they concern, for a rule known before sending (a
// length, two fields alike); the button that sends stays inactive while one is missing, and says nothing more. What
// only the server can tell is an error, after sending. Patterns: GOV.UK Password input, Primer.
import { useTexts } from "../i18n/index.js";
import UiIcon from "./UiIcon.vue";

defineProps<{ items: { label: string; met: boolean }[] }>();
const { t } = useTexts();
</script>

<template>
  <ul class="ui-criteria">
    <li v-for="item in items" :key="item.label" :class="['ui-criterion', { 'ui-criterion--met': item.met }]">
      <UiIcon v-if="item.met" name="check" :size="12" class="ui-criterion__mark" />
      <span v-else class="ui-criterion__mark ui-criterion__mark--empty" aria-hidden="true" />
      {{ item.label
      }}<span class="visually-hidden">{{ item.met ? t("kit.criterionMet") : t("kit.criterionMissing") }}</span>
    </li>
  </ul>
</template>

<style>
.ui-criteria {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12px;
  line-height: 16px;
}

.ui-criterion {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
}

.ui-criterion--met {
  color: var(--ok);
}

.ui-criterion__mark {
  flex: none;
}

.ui-criterion__mark--empty {
  width: 10px;
  height: 10px;
  margin: 0 1px;
  border: 1px solid var(--subtle);
  border-radius: 999px;
}
</style>
