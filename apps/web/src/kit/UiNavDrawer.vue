<script setup lang="ts">
// The menu of a phone: a button at the top right of every page, which opens the sections over the whole screen, with
// the account, the language and the theme at the bottom. Rule: on a narrow screen only, for the main menu; a choice
// in it closes it (the screen sets `open` back to false when the page changes). The top of the open menu holds the
// logo (the "brand" slot). Patterns: Apple HIG, Material Navigation drawer (modal).
import { DialogClose, DialogContent, DialogPortal, DialogRoot, DialogTitle, DialogTrigger } from "reka-ui";

import UiIcon from "./UiIcon.vue";

defineProps<{ label: string; closeLabel: string }>();
const open = defineModel<boolean>("open", { default: false });
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogTrigger class="ui-nav-drawer__button" :aria-label="label">
      <UiIcon name="menu" :size="20" />
    </DialogTrigger>
    <DialogPortal>
      <DialogContent class="ui-nav-drawer" :aria-describedby="undefined">
        <div class="ui-nav-drawer__head">
          <DialogTitle class="ui-nav-drawer__brand"><slot name="brand" /></DialogTitle>
          <DialogClose class="ui-nav-drawer__button" :aria-label="closeLabel">
            <UiIcon name="x" :size="20" />
          </DialogClose>
        </div>
        <div class="ui-nav-drawer__body"><slot /></div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.ui-nav-drawer {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--text);
}

.ui-nav-drawer__head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
  height: 52px;
  padding: 0 6px 0 16px;
  border-bottom: 1px solid var(--line);
}

.ui-nav-drawer__brand {
  display: flex;
  flex: 1;
  min-width: 0;
  margin: 0;
}

.ui-nav-drawer__button {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}

.ui-nav-drawer__button:hover {
  background: var(--hover);
}

.ui-nav-drawer__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 12px 8px max(8px, env(safe-area-inset-bottom));
  overflow-y: auto;
}
</style>
