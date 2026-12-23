<script setup lang="ts">
// The figures of the home page, never rounded up: each a value, its unit apart and smaller, and what it measures, by
// design or in the trials; then a line that dates them and links to how Pitrus works, which gives each and what it
// costs. One panel divided by lines: figures to read, not controls.
import { computed } from "vue";

import { useLocalePath, useTexts } from "../texts.ts";

const t = useTexts();
const localePath = useLocalePath();
const note = computed(() => t.value.numbers.note.split("{link}"));
</script>

<template>
  <div class="numbers" data-testid="home-numbers">
    <dl>
      <div v-for="item in t.numbers.items" :key="item.value">
        <dt>{{ item.label }}</dt>
        <dd>
          {{ item.value }}<span v-if="item.unit !== undefined" class="unit">{{ item.unit }}</span>
        </dd>
      </div>
    </dl>
    <p class="note">
      {{ note[0] }}<a :href="localePath('how-it-works#before-you-trust-it')">{{ t.numbers.link }}</a
      >{{ note[1] }}
    </p>
  </div>
</template>

<style scoped>
.numbers {
  margin: 24px 0 0;
}

/* The value above what it measures, as one reads a figure; the term stays first in the markup, as a list of terms. */
dl {
  display: grid;
  grid-template-columns: 1fr;
  gap: 1px;
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--line);
}

dl > div {
  display: flex;
  flex-direction: column-reverse;
  justify-content: flex-end;
  gap: 6px;
  padding: 20px;
  background: var(--bg);
}

dd {
  margin: 0;
  color: var(--text);
  font-size: 26px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.03em;
  line-height: 32px;
}

/* A line as high as its own text: the unit leaves its figure as high as one without a unit. */
.unit {
  margin-left: 0.25em;
  color: var(--muted);
  font-size: 0.6em;
  font-weight: 500;
  letter-spacing: 0;
  line-height: 1;
}

/* A word longer than its cell, in two columns on a phone, breaks rather than run into the next cell. */
dt {
  overflow-wrap: break-word;
  color: var(--muted);
  font-size: 14px;
  line-height: 20px;
}

.note {
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 14px;
}

@media (min-width: 360px) {
  dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  dl > div {
    padding: 16px;
  }
}

@media (min-width: 640px) {
  dl > div {
    padding: 24px;
  }

  dd {
    font-size: 32px;
    line-height: 40px;
  }
}

@media (min-width: 960px) {
  dl {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
