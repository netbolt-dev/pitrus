<script setup lang="ts">
// Wait. Rule: under a second, show nothing; from two to ten seconds, a spinner that says what it does (label); beyond,
// a bar with the percentage and the time left (UiProgress). Patterns: NN/g Progress indicators.
withDefaults(defineProps<{ label?: string | undefined; size?: number }>(), { label: undefined, size: 16 });
</script>

<template>
  <span v-if="label" class="ui-wait" role="status">
    <span class="ui-spinner" :class="`ui-spinner--${size}`" aria-hidden="true" />
    <span>{{ label }}</span>
  </span>
  <span v-else class="ui-spinner" :class="`ui-spinner--${size}`" aria-hidden="true" />
</template>

<style>
.ui-wait {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--muted);
}

.ui-spinner {
  display: inline-block;
  flex: none;
  width: 16px;
  height: 16px;
  border: 2px solid color-mix(in srgb, currentcolor 25%, transparent);
  border-top-color: currentcolor;
  border-radius: 999px;
  animation: ui-spin 0.8s linear infinite;
}

.ui-spinner--14 {
  width: 14px;
  height: 14px;
}

.ui-spinner--20 {
  width: 20px;
  height: 20px;
}

@keyframes ui-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
