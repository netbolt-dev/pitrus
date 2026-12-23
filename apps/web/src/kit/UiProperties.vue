<script setup lang="ts">
// Properties. Rule: a label at the left, its value at the right, one line each; on a page of one object, they make
// the column at the right. "Edit" (the "action" slot) opens the form. Rows are UiProperty. Patterns: Linear, Stripe.
withDefaults(defineProps<{ title?: string | undefined }>(), { title: undefined });
</script>

<template>
  <section class="ui-properties">
    <div v-if="title || $slots.action" class="ui-properties__head">
      <h2 v-if="title" class="ui-properties__title">{{ title }}</h2>
      <slot name="action" />
    </div>
    <dl class="ui-properties__list">
      <slot />
    </dl>
  </section>
</template>

<style>
.ui-properties {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.ui-properties__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ui-properties__title {
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}

.ui-properties__list {
  margin: 0;
  border-top: 1px solid var(--line);
}
</style>
