<script setup lang="ts">
// The head of a page about one subject below its section (a gesture, a database): the way back to the section
// (`back`), the kind of the subject in a few words above its title, its title (the only h1; the slot "title" for a
// title with a name in it), a line of context under it (slot "meta"), and its state at the right (slot "state", a
// UiStatus pill). A section's own page takes UiPageHeader. Patterns: Vercel Deployments, Linear.
import type { NavLink } from "./types.js";
import UiIcon from "./UiIcon.vue";

withDefaults(defineProps<{ kind: string; title: string; back?: NavLink | undefined }>(), { back: undefined });
</script>

<template>
  <header class="ui-subject-header">
    <RouterLink v-if="back?.to" class="ui-subject-header__back" :to="back.to">
      <UiIcon name="chevronLeft" :size="12" />{{ back.label }}
    </RouterLink>
    <div class="ui-subject-header__row">
      <div class="ui-subject-header__titles">
        <p class="ui-subject-header__kind">{{ kind }}</p>
        <h1 class="ui-subject-header__title">
          <slot name="title">{{ title }}</slot>
        </h1>
        <p v-if="$slots.meta" class="ui-subject-header__meta"><slot name="meta" /></p>
      </div>
      <div v-if="$slots.state" class="ui-subject-header__state"><slot name="state" /></div>
    </div>
  </header>
</template>

<style>
.ui-subject-header {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin-bottom: 28px;
}

.ui-subject-header__back {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--muted);
  text-decoration: none;
}

.ui-subject-header__back:hover {
  color: var(--text);
}

.ui-subject-header__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.ui-subject-header__titles {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ui-subject-header__kind {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-subject-header__title {
  font-size: 22px;
  line-height: 28px;
  font-weight: 600;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}

.ui-subject-header__meta {
  font-size: 12px;
  line-height: 18px;
  color: var(--muted);
}

.ui-subject-header__state {
  flex: none;
  margin-top: 8px;
}
</style>
