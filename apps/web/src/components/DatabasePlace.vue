<script setup lang="ts">
// Where a database is on the platform (docs/adr/0055), beside its name or alone: its project and its environment, or
// its host name, in a fixed pitch, until Pitrus read its place. Wherever a database is chosen or confirmed by its name.
import { computed } from "vue";

import { type Placed, placeText } from "../place.js";

const props = withDefaults(defineProps<Placed & { name?: string | undefined }>(), { name: undefined });
const text = computed(() => placeText(props));
</script>

<template>
  <span class="database-place">
    <span v-if="name !== undefined" class="database-place__name">{{ name }}</span>
    <span v-if="text" :class="{ mono: place.length === 0, subtle: name !== undefined }" data-testid="place">{{
      text
    }}</span>
  </span>
</template>

<style scoped>
.database-place {
  display: inline-flex;
  flex-wrap: wrap;
  column-gap: 8px;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
