<script setup lang="ts">
// A list of rows to touch, on a phone: each a title, a line under it, its state at the right and a chevron; a touch
// opens its detail (a UiSheet), never acts by itself. Rule: on a narrow screen only, where a table (UiTable) has no
// room; the gestures stay in the detail. Its title and count head it, as UiSection does on a computer. Patterns:
// Apple HIG Lists, Material Lists.
import type { TapItem } from "./types.js";
import UiIcon from "./UiIcon.vue";
import UiStatus from "./UiStatus.vue";

defineProps<{ title: string; count?: number | string | undefined; items: TapItem[] }>();
const emit = defineEmits<{ select: [key: string] }>();
</script>

<template>
  <section class="ui-tap-list">
    <h2 class="ui-tap-list__head">
      <span>{{ title }}</span>
      <span v-if="count !== undefined" class="ui-tap-list__count">{{ count }}</span>
    </h2>
    <ul class="ui-tap-list__items">
      <li v-for="item in items" :key="item.key">
        <button type="button" class="ui-tap-list__row" :data-key="item.key" @click="emit('select', item.key)">
          <span class="ui-tap-list__text">
            <span class="ui-tap-list__title">{{ item.title }}</span>
            <span v-if="item.detail" class="ui-tap-list__detail">{{ item.detail }}</span>
            <span v-if="item.code" class="ui-tap-list__detail mono">{{ item.code }}</span>
          </span>
          <UiStatus v-if="item.status" :tone="item.status.tone">{{ item.status.label }}</UiStatus>
          <UiIcon name="chevronRight" :size="16" class="subtle" />
        </button>
      </li>
    </ul>
  </section>
</template>

<style>
.ui-tap-list__head {
  display: flex;
  justify-content: space-between;
  margin: 0;
  padding: 20px 0 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--muted);
}

.ui-tap-list__count {
  font-variant-numeric: tabular-nums;
}

.ui-tap-list__items {
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-tap-list__row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 64px;
  padding: 10px 0;
  border: 0;
  border-bottom: 1px solid var(--line);
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.ui-tap-list__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ui-tap-list__title {
  font-size: 15px;
  font-weight: 600;
}

.ui-tap-list__detail {
  overflow: hidden;
  font-size: 13px;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
