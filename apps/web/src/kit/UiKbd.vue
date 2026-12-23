<script setup lang="ts">
// Shortcut. Rule: a few shortcuts, always shown next to the action they trigger, never only in a help page.
// Patterns: Linear, GitHub.
defineProps<{ keys: string[] }>();
</script>

<template>
  <span class="ui-kbd-group">
    <kbd v-for="key in keys" :key="key" class="ui-kbd">{{ key }}</kbd>
  </span>
</template>

<style>
.ui-kbd-group {
  display: inline-flex;
  gap: 3px;
}

.ui-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border: 1px solid var(--line-strong);
  border-bottom-width: 2px;
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1;
  color: var(--muted);
}
</style>
