<script setup lang="ts">
// Dialog. Rule: a short decision that blocks the rest; a long gesture gets its own page. The title asks the question
// or names the action. Cancel sits left of the main button; Escape closes; the focus goes back to the button that
// opened it. On opening, the focus goes to the first field of the dialog, where there is one, else to its first
// control. `wide` is for what is read side by side, such as a comparison: never for a longer form. The trigger is the optional "trigger" slot; the buttons go in the "actions" slot, the main one last.
// The windows of the kit with an overlay (this one, UiConfirmDialog, UiSheet, UiCommandPalette) share one level: the
// last opened is in front, with its overlay. Each enters the page as it opens (v-if on its portal), hence after those
// already open; mounted while closed, it would keep the place of its component, behind a window opened before it.
// Patterns: WAI-ARIA APG Dialog (Modal), NN/g Modal & Nonmodal.
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from "reka-ui";

import { useTexts } from "../i18n/index.js";
import UiIcon from "./UiIcon.vue";

withDefaults(
  defineProps<{ title: string; description?: string | undefined; dismissable?: boolean; wide?: boolean }>(),
  { description: undefined, dismissable: true, wide: false },
);
const open = defineModel<boolean>("open", { default: false });
const { t } = useTexts();

const FIELDS = "input:not([type='hidden']):not(:disabled), textarea:not(:disabled), [role='combobox']";

/** Gives the focus to the first field rather than to the close button, which comes first in the dialog. */
function focusField(event: Event): void {
  const content = event.target instanceof HTMLElement ? event.target : undefined;
  const field = content?.querySelector<HTMLElement>(FIELDS);
  if (field) {
    event.preventDefault();
    field.focus();
  }
}

/**
 * Gives the focus to the window behind when Reka UI, on closing, found nothing to give it back to: a button that works
 * is disabled, and had lost it before this dialog opened.
 */
function focusBehind(): void {
  queueMicrotask(() => {
    if (document.activeElement === document.body) {
      [...document.querySelectorAll<HTMLElement>(".ui-overlay + *")].at(-1)?.focus();
    }
  });
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>
    <DialogPortal v-if="open">
      <DialogOverlay class="ui-overlay" />
      <DialogContent
        :class="['ui-dialog', { 'ui-dialog--wide': wide }]"
        v-bind="description ? {} : { 'aria-describedby': undefined }"
        @open-auto-focus="focusField"
        @close-auto-focus="focusBehind"
        @escape-key-down="dismissable ? undefined : $event.preventDefault()"
        @pointer-down-outside="dismissable ? undefined : $event.preventDefault()"
      >
        <div class="ui-dialog__head">
          <DialogTitle class="ui-dialog__title">{{ title }}</DialogTitle>
          <DialogClose v-if="dismissable" class="ui-icon-button ui-icon-button--sm" :aria-label="t('kit.close')">
            <UiIcon name="x" :size="14" />
          </DialogClose>
        </div>
        <DialogDescription v-if="description" class="ui-dialog__description">{{ description }}</DialogDescription>
        <slot />
        <div v-if="$slots.actions" class="ui-dialog__actions">
          <slot name="actions" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.ui-overlay {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: var(--overlay);
}

.ui-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(440px, calc(100vw - 32px));
  max-height: calc(100vh - 64px);
  overflow-y: auto;
  padding: 20px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
  transform: translate(-50%, -50%);
}

.ui-dialog--wide {
  width: min(960px, calc(100vw - 32px));
  padding: 24px;
}

.ui-dialog:focus-visible {
  outline: none;
}

.ui-dialog__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.ui-dialog__title {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
}

.ui-dialog__description {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}

.ui-dialog__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
</style>
