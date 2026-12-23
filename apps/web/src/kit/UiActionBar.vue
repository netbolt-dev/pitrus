<script setup lang="ts">
// A bar held at the bottom of a phone's screen, over the page: what the gesture will do, in a line or two (the
// "summary" slot), then its button, the width of the screen (the default slot). Rule: on a narrow screen only, for
// the one gesture a page leads to (restore at this minute); the page leaves room under its content for it. Patterns:
// Apple HIG Toolbars, Material Bottom app bar.
</script>

<template>
  <div class="ui-action-bar">
    <div v-if="$slots.summary" class="ui-action-bar__summary"><slot name="summary" /></div>
    <div class="ui-action-bar__actions"><slot /></div>
  </div>
</template>

<style>
.ui-action-bar {
  position: sticky;
  bottom: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 16px -16px 0;
  padding: 12px 16px max(12px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--bg);
}

.ui-action-bar__summary {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 14px;
}

.ui-action-bar__actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ui-action-bar__actions > * {
  justify-content: center;
  width: 100%;
  min-height: 48px;
}
</style>
