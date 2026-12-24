<script setup lang="ts">
// The head of a page: its title (the only h1), what tells its subject from another of the same name when it has one
// (the "meta" slot), a line of context in a few words, the main action at the right (the "actions" slot), and the
// large figures below (the "stats" slot, UiStat).
withDefaults(defineProps<{ title: string; subtitle?: string | undefined }>(), { subtitle: undefined });
</script>

<template>
  <header class="ui-page-header">
    <div class="ui-page-header__row">
      <div class="ui-page-header__titles">
        <h1 class="ui-page-header__title">{{ title }}</h1>
        <p v-if="$slots.meta" class="ui-page-header__meta"><slot name="meta" /></p>
        <p v-if="subtitle" class="ui-page-header__subtitle">{{ subtitle }}</p>
      </div>
      <div v-if="$slots.actions" class="actions"><slot name="actions" /></div>
    </div>
    <div v-if="$slots.stats" class="ui-stats"><slot name="stats" /></div>
  </header>
</template>

<style>
.ui-page-header {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.ui-page-header__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}

.ui-page-header__titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ui-page-header__title {
  font-size: 22px;
  line-height: 28px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.ui-page-header__meta {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
}

.ui-page-header__subtitle {
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}
</style>
