<script setup lang="ts">
// What it takes to back up and restore a PostgreSQL database of Dokploy with pgBackRest, beside what Pitrus takes: two
// columns, each with what you set up once and what you do to restore. The length of each list is the point. The steps
// done by hand on the server are marked with a terminal, the others with a check; the text says the same.
import SiteIcon from "./SiteIcon.vue";
import { useTexts } from "../texts.ts";

const t = useTexts();
</script>

<template>
  <figure class="setup-compared">
    <figcaption class="visually-hidden">{{ t.setup.title }}</figcaption>
    <div class="columns">
      <section
        v-for="side in [t.setup.pgbackrest, t.setup.pitrus]"
        :key="side.name"
        :class="{ ours: side === t.setup.pitrus }"
      >
        <p class="name">{{ side.name }}</p>
        <p class="phase">{{ t.setup.setUp }}</p>
        <ul>
          <li v-for="item in side.setUp" :key="item">
            <SiteIcon :name="side === t.setup.pitrus ? 'tick' : 'terminal'" :size="18" />
            <span>{{ item }}</span>
          </li>
        </ul>
        <p class="phase">{{ t.setup.restore }}</p>
        <ol>
          <li v-for="item in side.restore" :key="item">
            <SiteIcon :name="side === t.setup.pitrus ? 'tick' : 'terminal'" :size="18" />
            <span>{{ item }}</span>
          </li>
        </ol>
      </section>
    </div>
  </figure>
</template>

<style scoped>
.setup-compared {
  container-type: inline-size;
  margin: 28px 0;
}

.columns {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}

section {
  padding: 16px 18px 6px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  background: var(--surface);
}

section.ours {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}

.name {
  margin: 0 0 4px;
  font-size: 17px;
  font-weight: 600;
  line-height: 24px;
}

.phase {
  margin: 14px 0 6px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 16px;
  text-transform: uppercase;
}

ul,
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  margin: 0 0 8px;
  font-size: 14px;
  line-height: 20px;
}

li .site-icon {
  margin-top: 1px;
  color: var(--subtle);
}

.ours li .site-icon {
  color: var(--ok);
}

@container (min-width: 600px) {
  .columns {
    grid-template-columns: 1fr 1fr;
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
