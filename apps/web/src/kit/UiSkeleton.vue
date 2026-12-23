<script setup lang="ts">
// Skeleton. Rule: in place of a list being loaded for more than a second, the shape of its rows; hidden from
// assistive technologies, which hear the status of the page instead. Patterns: NN/g Skeleton screens.
withDefaults(defineProps<{ lines?: number }>(), { lines: 3 });
</script>

<template>
  <div class="ui-skeleton" aria-hidden="true">
    <span v-for="line in lines" :key="line" class="ui-skeleton__line" />
  </div>
</template>

<style>
.ui-skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ui-skeleton__line {
  height: 12px;
  border-radius: var(--radius-sm);
  background: var(--hover);
  animation: ui-pulse 1.6s ease-in-out infinite;
}

.ui-skeleton__line:nth-child(3n + 2) {
  width: 80%;
}

.ui-skeleton__line:nth-child(3n) {
  width: 60%;
}

@keyframes ui-pulse {
  50% {
    opacity: 0.45;
  }
}
</style>
