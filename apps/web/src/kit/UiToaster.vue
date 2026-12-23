<script setup lang="ts">
// Where toasts appear (toast.ts): at the bottom right, one at a time. Part of UiProvider.
import { ToastClose, ToastPortal, ToastRoot, ToastTitle, ToastViewport, useToastManager } from "reka-ui";

import { useTexts } from "../i18n/index.js";
import UiIcon from "./UiIcon.vue";

const { t } = useTexts();
const { toasts } = useToastManager();
</script>

<template>
  <ToastPortal>
    <!-- Not a list: Reka UI puts its own elements next to the toasts, which a list may not hold. -->
    <ToastViewport class="ui-toasts" as="div">
      <ToastRoot v-for="toast in toasts" :key="toast.id" :toast="toast" class="ui-toast" as="div">
        <UiIcon name="check" :size="14" class="ui-toast__icon" />
        <ToastTitle class="ui-toast__title">{{ toast.title }}</ToastTitle>
        <ToastClose class="ui-icon-button ui-icon-button--sm" :aria-label="t('kit.close')">
          <UiIcon name="x" :size="14" />
        </ToastClose>
      </ToastRoot>
    </ToastViewport>
  </ToastPortal>
</template>

<style>
.ui-toasts {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 70;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(380px, calc(100vw - 48px));
  margin: 0;
  padding: 0;
  list-style: none;
  outline: none;
}

.ui-toast {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 8px 10px 14px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
  font-size: 13px;
}

.ui-toast__icon {
  color: var(--ok);
}

.ui-toast__title {
  flex: 1;
}
</style>
