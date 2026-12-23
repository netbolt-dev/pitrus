<script setup lang="ts">
// Bullet list. Rule: what the person reads before deciding, in groups under a short title: each sentence after a dot
// in the tone of its group, err for what is lost, warn for what changes, ok for what stays, none for a plain fact; the
// names it lists under it, in monospace. `rows` draws each sentence on a line of its own, an icon of its tone before
// it and a value at its end (`aside`), for what a check found. The sentence carries the meaning, the colour confirms
// it. Patterns: GitHub danger zone, Stripe.
import type { IconName } from "./icons.js";
import type { BulletGroup, BulletItem, Tone } from "./types.js";
import UiIcon from "./UiIcon.vue";

withDefaults(defineProps<{ groups: BulletGroup[]; rows?: boolean }>(), { rows: false });

const ICONS: Record<Tone, IconName> = { ok: "check", warn: "alert", err: "x", info: "info", none: "database" };

function toneOf(group: BulletGroup, item: BulletItem): Tone {
  return item.tone ?? group.tone ?? "none";
}
</script>

<template>
  <div :class="['ui-bullets', { 'ui-bullets--rows': rows }]">
    <div v-for="(group, index) in groups" :key="group.title ?? index" class="ui-bullets__group">
      <h3 v-if="group.title" class="ui-bullets__title">{{ group.title }}</h3>
      <ul class="ui-bullets__list">
        <li
          v-for="(item, itemIndex) in group.items"
          :key="itemIndex"
          :class="['ui-bullets__item', `ui-bullets__item--${toneOf(group, item)}`]"
          :data-bullet="item.kind"
        >
          <UiIcon v-if="rows" :name="item.icon ?? ICONS[toneOf(group, item)]" :size="14" class="ui-bullets__icon" />
          <span v-else class="ui-dot" :class="`ui-dot--${toneOf(group, item)}`" aria-hidden="true" />
          <span class="ui-bullets__text">
            <span class="ui-bullets__line">
              <span>{{ item.text }}</span>
              <span v-if="item.aside" class="ui-bullets__aside">{{ item.aside }}</span>
            </span>
            <span v-if="item.note" class="ui-bullets__note">{{ item.note }}</span>
            <span v-for="detail in item.details ?? []" :key="detail" class="ui-bullets__detail">{{ detail }}</span>
          </span>
        </li>
      </ul>
    </div>
  </div>
</template>

<style>
.ui-bullets {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ui-bullets__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ui-bullets__title {
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
  color: var(--muted);
}

.ui-bullets__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ui-bullets__item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 13px;
  line-height: 20px;
}

.ui-bullets__item > .ui-dot {
  flex: none;
  transform: translateY(-2px);
}

.ui-bullets__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.ui-bullets__line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.ui-bullets__aside {
  flex: none;
  font-variant-numeric: tabular-nums;
}

.ui-bullets__note {
  font-size: 12px;
  line-height: 18px;
  color: var(--muted);
}

.ui-bullets__detail {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 20px;
  color: var(--muted);
  overflow-wrap: anywhere;
}

.ui-bullets--rows .ui-bullets__list {
  gap: 0;
}

.ui-bullets--rows .ui-bullets__item {
  align-items: flex-start;
  padding: 12px 0;
  border-top: 1px solid var(--line);
}

.ui-bullets__icon {
  flex: none;
  margin-top: 3px;
  color: var(--subtle);
}

.ui-bullets__item--ok .ui-bullets__icon {
  color: var(--ok);
}

.ui-bullets__item--warn .ui-bullets__icon {
  color: var(--warn);
}

.ui-bullets__item--err .ui-bullets__icon {
  color: var(--err);
}
</style>
