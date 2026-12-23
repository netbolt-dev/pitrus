<script setup lang="ts">
// The facts under the buttons of the home page: the latest release and its date (CHANGELOG.md), or that there is none
// yet; the license; what Pitrus supports.
import { computed } from "vue";

import { data } from "../../../src/releases.data.ts";
import { format } from "../../i18n/index.ts";
import { useLanguage, useTexts } from "../texts.ts";

const t = useTexts();
const language = useLanguage();

const status = computed(() => {
  const latest = data.latest;
  if (latest === null) return t.value.facts.status;
  const date = new Intl.DateTimeFormat(language.value, { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(latest.date),
  );
  return format(t.value.facts.release, { version: latest.version, date });
});
</script>

<template>
  <ul class="facts" data-testid="home-facts">
    <li>{{ status }}</li>
    <li>{{ t.facts.license }}</li>
    <li>{{ t.facts.platforms }}</li>
  </ul>
</template>

<style scoped>
/*
 * In Geist Mono: facts, set apart from the prose. One per line on a narrow screen; from 960 px, in one row, separated
 * by a dot drawn between them, not written, and never wrapped, since a second line would start with a dot: each
 * language's facts fit the 800 px of the hero's column, with room to spare for a system that draws the font wider, as
 * Linux does, and a longer row would overflow it on both sides, centred.
 */
.facts {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: center;
  margin: 24px 0 0;
  padding: 0;
  list-style: none;
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 20px;
}

.facts li {
  margin: 0;
  text-align: center;
}

@media (min-width: 960px) {
  .facts {
    flex-direction: row;
    gap: 0;
    justify-content: center;
  }

  .facts li {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    white-space: nowrap;
  }

  .facts li + li::before {
    width: 3px;
    height: 3px;
    margin: 0 8px;
    border-radius: 50%;
    background: var(--subtle);
    content: "";
  }
}
</style>
