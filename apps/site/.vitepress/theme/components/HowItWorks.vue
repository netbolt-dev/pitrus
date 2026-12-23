<script setup lang="ts">
// The diagram of how Pitrus works: the database, the agent that follows it like a replica, the bucket it fills with
// encrypted backups, and the restored database next to the original; under them, the interface that drives Dokploy.
// A list in reading order, so that it reads without the drawing: each arrow's verb is part of the step it leads to.
// In a row when the figure is wide enough, in a column otherwise.
import { computed } from "vue";

import type { IconName } from "./SiteIcon.vue";
import SiteIcon from "./SiteIcon.vue";
import { useTexts } from "../texts.ts";

const t = useTexts();
const steps = computed((): { icon: IconName; title: string; note: string; edge?: string; accent?: boolean }[] => {
  const d = t.value.diagram;
  return [
    { icon: "database", title: d.database, note: d.databaseNote },
    { icon: "stream", title: d.agent, note: d.agentNote, edge: d.replica },
    { icon: "bucket", title: d.bucket, note: d.bucketNote, edge: d.encrypt },
    { icon: "restored", title: d.restored, note: d.restoredNote, edge: d.restore, accent: true },
  ];
});
</script>

<template>
  <figure class="how-it-works">
    <figcaption class="visually-hidden">{{ t.diagram.title }}</figcaption>
    <ol class="flow">
      <li v-for="step in steps" :key="step.title" :class="{ accent: step.accent }">
        <span v-if="step.edge" class="edge">
          <svg class="arrow" viewBox="0 0 40 12" aria-hidden="true" focusable="false">
            <path d="M1 6h36M32 1.5L37.5 6 32 10.5" />
          </svg>
          <span class="verb">{{ step.edge }}</span>
        </span>
        <span class="node">
          <SiteIcon :name="step.icon" :size="28" />
          <strong>{{ step.title }}</strong>
          <span class="note">{{ step.note }}</span>
        </span>
      </li>
    </ol>
    <p class="driver">
      <SiteIcon name="browser" :size="22" />
      <span>
        <strong>{{ t.diagram.interface }}</strong>{{ " " }}<span class="note">{{ t.diagram.interfaceNote }}</span>
      </span>
    </p>
  </figure>
</template>

<style scoped>
.how-it-works {
  container-type: inline-size;
  margin: 28px 0;
}

.flow {
  display: flex;
  flex-direction: column;
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.flow li {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin: 0;
}

.node {
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: 12px;
  align-items: center;
  padding: 14px 16px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  background: var(--surface);
  line-height: 20px;
}

.node .site-icon {
  grid-row: span 2;
  color: var(--accent-text);
}

.node strong {
  font-size: 15px;
}

.note {
  color: var(--muted);
  font-size: 14px;
}

.accent .node {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}

/* The arrow into a step, with its verb: downwards in a column. */
.edge {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding-left: 26px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
}

.arrow {
  width: 28px;
  height: 12px;
  transform: rotate(90deg);
  fill: none;
  stroke: var(--subtle);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.driver {
  display: flex;
  gap: 12px;
  align-items: center;
  margin: 16px 0 0;
  padding: 12px 16px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-lg);
  line-height: 20px;
}

/* Its name and what it does read as one sentence, which wraps as one: what it does never begins a line of its own. */
.driver > span {
  display: block;
}

/* Its icon, smaller, centred in the place of the steps' 28 px icons: its text starts where theirs does. */
.driver .site-icon {
  flex: none;
  margin-inline: 3px;
  color: var(--muted);
}

.driver strong {
  font-size: 15px;
}

/* In a row: each step a column, the arrow and its verb above the gap between two steps. */
@container (min-width: 760px) {
  .flow {
    flex-direction: row;
    gap: 84px;
  }

  .flow li {
    position: relative;
    flex: 1 1 0;
  }

  .node {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    height: 100%;
  }

  .edge {
    position: absolute;
    top: 30px;
    right: calc(100% + 2px);
    flex-direction: column-reverse;
    gap: 2px;
    width: 80px;
    min-height: 0;
    padding: 0;
    text-align: center;
  }

  .arrow {
    width: 40px;
    transform: none;
  }
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
