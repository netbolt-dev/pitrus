<script setup lang="ts">
// Code block. Rule: text of several lines to paste elsewhere as it is (a command, a configuration), read-only, in a
// fixed pitch, with its button to copy it whole. Lines never wrap: a long line scrolls. One line goes in UiCopyValue.
// When the browser refuses the clipboard, the lines are selected and the head says to copy them by hand.
// Patterns: Primer ClipboardCopy, Geist Snippet, GOV.UK Code.
import { useId, useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import { useCopy } from "./copy.js";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ code: string; label: string }>();
const { t } = useTexts();
const id = useId();
const shown = useTemplateRef<HTMLElement>("shown");
const { copied, refused, copy } = useCopy(
  () => props.code,
  () => shown.value,
);
</script>

<template>
  <figure class="ui-code" :aria-labelledby="`${id}-label`">
    <figcaption class="ui-code__head">
      <span :id="`${id}-label`" class="ui-code__label">{{ label }}</span>
      <span v-if="refused" class="ui-copy__refused ui-code__refused" role="alert">{{ t("kit.copyRefused") }}</span>
      <button
        type="button"
        :class="['ui-copy-inline__button', 'ui-code__copy', { 'ui-copy__button--done': copied }]"
        :aria-label="t('kit.copyNamed', { name: label })"
        @click="copy"
      >
        <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
      </button>
      <span class="visually-hidden" aria-live="polite"
        ><template v-if="copied">{{ t("kit.copied") }}</template></span
      >
    </figcaption>
    <!-- Focusable, so that a line longer than the block can be scrolled from the keyboard; a region, so that its name
    is read when it takes the focus. -->
    <pre
      class="ui-code__body mono"
      tabindex="0"
      role="region"
      :aria-labelledby="`${id}-label`"
    ><code ref="shown">{{ code }}</code></pre>
  </figure>
</template>

<style>
.ui-code {
  max-width: 720px;
  margin: 0;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  background: var(--raised);
  overflow: hidden;
}

.ui-code__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 4px 4px 12px;
  border-bottom: 1px solid var(--line);
}

.ui-code__refused {
  flex: 1;
  margin: 0;
  text-align: right;
}

.ui-code__label {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}

.ui-code__body {
  margin: 0;
  padding: 12px;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre;
  overflow-x: auto;
}

.ui-code__body:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>
