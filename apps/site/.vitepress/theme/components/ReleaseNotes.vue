<script setup lang="ts">
// The release notes, rendered from CHANGELOG.md (src/releases.data.ts), in English in every language.
import { data } from "../../../src/releases.data.ts";
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- the notes come from CHANGELOG.md of the repository, rendered at build -->
  <div v-if="data.html !== ''" class="release-notes" lang="en" v-html="data.html"></div>
  <slot v-else />
</template>
