<script setup lang="ts">
// Progress. Rule: for a wait beyond ten seconds, a bar with the percentage and the time left; shorter waits get a
// spinner (UiSpinner) or nothing. Patterns: NN/g Progress indicators.
import { ProgressIndicator, ProgressRoot } from "reka-ui";
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";

const props = defineProps<{ label: string; value: number; remaining: string }>();
const { t } = useTexts();
const percent = computed(() => Math.round(Math.min(100, Math.max(0, props.value))));
</script>

<template>
  <div class="ui-progress">
    <div class="ui-progress__head">
      <span>{{ label }}</span>
      <span class="mono muted">{{ t("kit.progress", { percent, remaining }) }}</span>
    </div>
    <ProgressRoot :model-value="percent" :max="100" class="ui-progress__track" :aria-label="label">
      <ProgressIndicator class="ui-progress__bar" :style="{ transform: `translateX(-${100 - percent}%)` }" />
    </ProgressRoot>
  </div>
</template>

<style>
.ui-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 420px;
  font-size: 13px;
}

.ui-progress__head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.ui-progress__track {
  position: relative;
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--hover);
}

.ui-progress__bar {
  width: 100%;
  height: 100%;
  background: var(--accent);
  transition: transform 0.3s;
}
</style>
