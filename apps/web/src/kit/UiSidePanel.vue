<script setup lang="ts">
// Side panel. Rule: the detail of a row without leaving the list, which stays readable and clickable: a click on
// another row changes the detail, Escape or the close button closes it. A gesture that lasts gets its own page.
// Patterns: NN/g Nonmodal, Material Side sheet.
import { DialogClose, DialogContent, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";

import { useTexts } from "../i18n/index.js";
import UiIcon from "./UiIcon.vue";

defineProps<{ title: string }>();
const open = defineModel<boolean>("open", { default: false });
const { t } = useTexts();
</script>

<template>
  <DialogRoot v-model:open="open" :modal="false">
    <DialogPortal>
      <DialogContent
        class="ui-panel"
        :aria-describedby="undefined"
        @interact-outside="$event.preventDefault()"
        @open-auto-focus="$event.preventDefault()"
      >
        <div class="ui-dialog__head">
          <DialogTitle class="ui-dialog__title">{{ title }}</DialogTitle>
          <DialogClose class="ui-icon-button ui-icon-button--sm" :aria-label="t('kit.close')">
            <UiIcon name="x" :size="14" />
          </DialogClose>
        </div>
        <slot />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.ui-panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: min(380px, 100vw);
  padding: 20px;
  overflow-y: auto;
  border-left: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
</style>
