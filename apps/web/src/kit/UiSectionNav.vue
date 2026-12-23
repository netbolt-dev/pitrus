<script setup lang="ts">
// The sections of a long page, listed beside it: each its name and, after, its state in a word, the section on screen
// marked. Rule: for a page of settings or a form of several sections that people come back to one at a time; the
// links lead to the sections' anchors, which stay the same. Hidden on a narrow screen, where the page reads top to
// bottom. Patterns: Stripe settings, Primer UnderlineNav (vertical).
import { onBeforeUnmount, onMounted, ref } from "vue";

import type { Tone } from "./types.js";

const props = defineProps<{
  label: string;
  items: { id: string; label: string; state?: string | undefined; tone?: Tone | undefined }[];
}>();
const current = ref(props.items[0]?.id);
let observer: IntersectionObserver | undefined;

onMounted(() => {
  // The section on screen is the highest one whose top has crossed the upper third of the window.
  observer = new IntersectionObserver(
    (entries) => {
      const seen = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target.id);
      const first = props.items.find((item) => seen.includes(item.id));
      if (first !== undefined) current.value = first.id;
    },
    { rootMargin: "0px 0px -66% 0px" },
  );
  for (const item of props.items) {
    const section = document.getElementById(item.id);
    if (section !== null) observer.observe(section);
  }
});

onBeforeUnmount(() => {
  observer?.disconnect();
});
</script>

<template>
  <nav class="ui-section-nav" :aria-label="label">
    <a
      v-for="item in items"
      :key="item.id"
      :href="`#${item.id}`"
      :class="['ui-section-nav__link', { 'ui-section-nav__link--current': current === item.id }]"
      :aria-current="current === item.id ? 'location' : undefined"
      @click="current = item.id"
    >
      <span class="ui-section-nav__label">{{ item.label }}</span>
      <span v-if="item.state" class="ui-section-nav__state">
        <span class="ui-dot" :class="`ui-dot--${item.tone ?? 'none'}`" aria-hidden="true" />
        {{ item.state }}
      </span>
    </a>
  </nav>
</template>

<style>
.ui-section-nav {
  position: sticky;
  top: 24px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-self: start;
}

.ui-section-nav__link {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 8px;
  min-width: 0;
  overflow-wrap: anywhere;
  padding: 7px 10px;
  border-radius: var(--radius-md);
  color: var(--muted);
  font-size: 13px;
  text-decoration: none;
}

.ui-section-nav__link:hover {
  background: var(--hover);
  color: var(--text);
}

.ui-section-nav__link--current {
  background: var(--raised);
  color: var(--text);
  font-weight: 500;
}

.ui-section-nav__state {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
}

.ui-section-nav__state .ui-dot {
  width: 6px;
  height: 6px;
}

@media (max-width: 760px) {
  .ui-section-nav {
    display: none;
  }
}
</style>
