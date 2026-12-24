<script setup lang="ts">
// A sheet that rises from the bottom of a phone's screen, over the page: the detail of a card, or the confirmation
// of a gesture. Rule: on a narrow screen only, where a side panel (UiSidePanel) or a dialog (UiDialog) has no room;
// a tap outside, a swipe of the back gesture or Escape closes it. The state of its subject at the right of the title
// (the "aside" slot), the actions at the bottom (the "actions" slot). Patterns: Apple HIG Sheets, Material Bottom
// sheet.
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";

withDefaults(defineProps<{ title: string; description?: string | undefined }>(), { description: undefined });
const open = defineModel<boolean>("open", { default: false });
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal v-if="open">
      <DialogOverlay class="ui-overlay" />
      <DialogContent class="ui-sheet" v-bind="description ? {} : { 'aria-describedby': undefined }">
        <span class="ui-sheet__handle" aria-hidden="true" />
        <div class="ui-sheet__head">
          <DialogTitle class="ui-sheet__title">{{ title }}</DialogTitle>
          <slot name="aside" />
        </div>
        <DialogDescription v-if="description" class="ui-sheet__description">{{ description }}</DialogDescription>
        <div class="ui-sheet__body"><slot /></div>
        <div v-if="$slots.actions" class="ui-sheet__actions"><slot name="actions" /></div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.ui-sheet {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  max-height: 88vh;
  padding: 8px 16px max(16px, env(safe-area-inset-bottom));
  overflow-y: auto;
  border-top: 1px solid var(--line);
  border-radius: 16px 16px 0 0;
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}

.ui-sheet__handle {
  width: 36px;
  height: 5px;
  margin: 0 auto 12px;
  border-radius: 999px;
  background: var(--line-strong);
}

.ui-sheet__head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.ui-sheet__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 20px;
  line-height: 26px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.ui-sheet__description {
  margin: 2px 0 0;
  font-size: 14px;
  color: var(--muted);
}

.ui-sheet__body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 16px;
}

.ui-sheet__actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 16px;
}

.ui-sheet__actions > * {
  justify-content: center;
  width: 100%;
  min-height: 44px;
}
</style>
