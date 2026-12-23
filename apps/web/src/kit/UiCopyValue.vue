<script setup lang="ts">
// Value to copy. Rule: read-only, copied in one click; the button confirms in place ("Copied"), without a toast.
// "field" shows the value in a box with its button; "inline" puts a small copy button after a value shown in the text;
// "button" is a button alone, named by `label`, for a value shown above it in another form (the recovery codes in a
// grid).
// When the browser refuses the clipboard, the value is selected and a line under it says to copy it by hand.
// Patterns: Primer ClipboardCopy, Geist Snippet.
import { useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import { useCopy } from "./copy.js";
import UiIcon from "./UiIcon.vue";
import UiTooltip from "./UiTooltip.vue";

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ value: string; label: string; variant?: "field" | "inline" | "button" }>(), {
  variant: "field",
});
const emit = defineEmits<{ copied: [] }>();
const { t } = useTexts();
const shown = useTemplateRef<HTMLElement>("shown");
const { copied, refused, copy } = useCopy(
  () => props.value,
  () => shown.value,
  () => {
    emit("copied");
  },
);
</script>

<template>
  <div v-if="variant === 'field'" class="ui-copy-field">
    <div class="ui-copy" role="group" :aria-label="label">
      <span ref="shown" class="ui-copy__value mono" v-bind="$attrs">{{ value }}</span>
      <button type="button" :class="['ui-copy__button', { 'ui-copy__button--done': copied }]" @click="copy">
        <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
        <span aria-live="polite">{{ copied ? t("kit.copied") : t("kit.copy") }}</span>
      </button>
    </div>
    <p v-if="refused" class="ui-copy__refused" role="alert">{{ t("kit.copyRefused") }}</p>
  </div>
  <span v-else-if="variant === 'button'" class="ui-copy-only">
    <button type="button" :class="['ui-copy-only__button', { 'ui-copy__button--done': copied }]" @click="copy">
      <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
      <span aria-live="polite">{{ copied ? t("kit.copied") : label }}</span>
    </button>
    <template v-if="refused">
      <span ref="shown" class="ui-copy-only__value mono" v-bind="$attrs">{{ value }}</span>
      <span class="ui-copy__refused" role="alert">{{ t("kit.copyRefused") }}</span>
    </template>
  </span>
  <span v-else class="ui-copy-inline">
    <span ref="shown" class="mono" v-bind="$attrs">{{ value }}</span>
    <UiTooltip :text="copied ? t('kit.copied') : t('kit.copy')">
      <button
        type="button"
        :class="['ui-copy-inline__button', { 'ui-copy__button--done': copied }]"
        :aria-label="t('kit.copyNamed', { name: label })"
        @click="copy"
      >
        <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
      </button>
    </UiTooltip>
    <span class="visually-hidden" aria-live="polite"
      ><template v-if="copied">{{ t("kit.copied") }}</template></span
    >
    <span v-if="refused" class="ui-copy__refused" role="alert">{{ t("kit.copyRefused") }}</span>
  </span>
</template>

<style>
.ui-copy-field {
  width: 100%;
  max-width: 520px;
}

.ui-copy {
  display: flex;
  width: 100%;
  max-width: 520px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  overflow: hidden;
}

.ui-copy__value {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 12px;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ui-copy__button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 12px;
  border: 0;
  border-left: 1px solid var(--line-strong);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.ui-copy__button:hover {
  background: var(--hover);
}

.ui-copy__button--done {
  color: var(--ok);
}

.ui-copy__refused {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--err);
}

.ui-copy-inline .ui-copy__refused {
  margin: 0 0 0 4px;
}

.ui-copy-only {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.ui-copy-only__button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.ui-copy-only__button:hover {
  background: var(--hover);
}

.ui-copy-only__value {
  font-size: 12px;
  white-space: pre-wrap;
}

.ui-copy-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ui-copy-inline__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.ui-copy-inline__button:hover {
  background: var(--hover);
  color: var(--text);
}
</style>
