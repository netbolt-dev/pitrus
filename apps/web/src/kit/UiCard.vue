<script setup lang="ts">
// Card. Rule: what the person does or reads beside the steps of a gesture, in a frame of its own: its title, a
// sentence, its content, and its actions at its foot (slot "actions"). `mark` puts a tick or a spinner before the
// title, for what is done or under way. `tone` "err" frames what stops the gesture; "warn" colours the `kicker`, a few
// words above the title, such as where the person acts. `label` makes the title a small label, for a note beside the
// main card. Patterns: Vercel Deployments, Linear.
import { useId } from "vue";

import UiIcon from "./UiIcon.vue";
import UiSpinner from "./UiSpinner.vue";

withDefaults(
  defineProps<{
    title: string;
    description?: string | undefined;
    kicker?: string | undefined;
    mark?: "done" | "running" | undefined;
    tone?: "err" | "warn" | undefined;
    label?: boolean;
  }>(),
  { description: undefined, kicker: undefined, mark: undefined, tone: undefined, label: false },
);
const id = useId();
</script>

<template>
  <section :class="['ui-card', tone ? `ui-card--${tone}` : undefined]" :aria-labelledby="id">
    <p v-if="kicker" class="ui-card__kicker">{{ kicker }}</p>
    <h2 :id="id" :class="['ui-card__title', { 'ui-card__title--label': label }]">
      <span v-if="mark === 'done'" class="ui-card__mark" aria-hidden="true"><UiIcon name="check" :size="12" /></span>
      <UiSpinner v-else-if="mark === 'running'" :size="14" />
      {{ title }}
    </h2>
    <p v-if="description" class="ui-card__description">{{ description }}</p>
    <div v-if="$slots.default" class="ui-card__body"><slot /></div>
    <div v-if="$slots.actions" class="actions ui-card__actions"><slot name="actions" /></div>
  </section>
</template>

<style>
.ui-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.ui-card--err {
  border-color: color-mix(in srgb, var(--err) 45%, var(--line));
}

.ui-card__kicker {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-card--warn .ui-card__kicker {
  color: var(--warn);
}

.ui-card__title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

.ui-card__title--label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  color: var(--muted);
}

.ui-card__mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ok) 16%, transparent);
  color: var(--ok);
}

.ui-card__description {
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}

.ui-card__body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
  line-height: 20px;
}

.ui-card__actions {
  margin-top: 8px;
}
</style>
