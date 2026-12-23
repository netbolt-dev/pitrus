<script setup lang="ts">
// A row of UiProperties: its label, and its value in the default slot.
defineProps<{ label: string }>();
</script>

<template>
  <div class="ui-property">
    <dt class="ui-property__label">{{ label }}</dt>
    <dd class="ui-property__value"><slot /></dd>
  </div>
</template>

<style>
.ui-property {
  display: grid;
  grid-template-columns: minmax(96px, 140px) minmax(0, 1fr);
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  line-height: 20px;
}

.ui-property__label {
  color: var(--muted);
}

.ui-property__value {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
