<script setup lang="ts">
// The recovery codes, shown once: in a frame with their count, a button that copies them and one that downloads them
// as a text file made in the browser, numbered, and the advice on where to keep them. The first visit and My account
// show them the same way.
import { useTexts } from "../i18n/index.js";
import { UiButton, UiCopyValue, UiIcon } from "../kit/index.js";

const props = defineProps<{ codes: readonly string[] }>();
const { t } = useTexts();

/** A text file of the codes, one a line, made here: the codes never travel again. */
function download(): void {
  const url = URL.createObjectURL(new Blob([`${props.codes.join("\n")}\n`], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "pitrus-recovery-codes.txt";
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <div class="codes-frame">
    <div class="codes-frame__head">
      <span class="muted">{{ t("recoveryCodes.count", { count: codes.length }) }}</span>
      <div class="codes-frame__tools">
        <UiCopyValue :value="codes.join('\n')" :label="t('recoveryCodes.copy')" variant="button" />
        <UiButton size="sm" icon="download" @click="download">{{ t("recoveryCodes.download") }}</UiButton>
      </div>
    </div>
    <ol class="codes-frame__list mono" :aria-label="t('recoveryCodes.listLabel')" data-testid="recovery-codes">
      <li v-for="code in codes" :key="code">
        <code>{{ code }}</code>
      </li>
    </ol>
  </div>
  <p class="codes-note">
    <UiIcon name="alert" :size="14" class="codes-note__icon" />
    <span>{{ t("recoveryCodes.keepAdvice") }}</span>
  </p>
</template>

<style scoped>
.codes-frame {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
}

.codes-frame__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 10px 16px;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
}

.codes-frame__tools {
  display: flex;
  gap: 8px;
}

.codes-frame__list {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px 24px;
  margin: 0;
  padding: 18px 16px 18px 44px;
  font-size: 13px;
}

.codes-frame__list li::marker {
  color: var(--subtle);
  font-size: 11px;
}

.codes-note {
  display: flex;
  gap: 8px;
  color: var(--muted);
  font-size: 13px;
}

.codes-note__icon {
  flex: none;
  margin-top: 3px;
  color: var(--warn);
}

@media (width <= 480px) {
  .codes-frame__list {
    grid-template-columns: 1fr;
  }
}
</style>
