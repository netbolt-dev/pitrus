<script setup lang="ts">
// A line under the installation's steps on the home page while CHANGELOG.md lists no release: the template's image
// cannot be pulled yet, and the installation guide says how to build it from the repository. It goes with the first
// release, as the buttons change (HeroActions.vue).
import { computed } from "vue";

import { data } from "../../../src/releases.data.ts";
import { useLocalePath, useTexts } from "../texts.ts";

const t = useTexts();
const localePath = useLocalePath();
const parts = computed(() => t.value.beforeRelease.text.split("{link}"));
</script>

<template>
  <p v-if="data.latest === null" data-testid="before-release">
    {{ parts[0]
    }}<a :href="localePath('guides/install#1-create-the-service-from-the-template')">{{ t.beforeRelease.link }}</a
    >{{ parts[1] }}
  </p>
</template>
