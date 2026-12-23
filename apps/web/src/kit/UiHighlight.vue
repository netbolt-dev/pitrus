<script setup lang="ts">
// A label with the part that matches the query set apart (match.ts).
import { computed } from "vue";

import { useTexts } from "../i18n/index.js";
import { findMatch } from "./match.js";

const props = defineProps<{ text: string; query: string }>();
const { locale } = useTexts();
const parts = computed(() => findMatch(props.text, props.query, locale.value));
</script>

<template>
  <span v-if="parts"
    >{{ parts.before }}<mark v-if="parts.match" class="ui-match">{{ parts.match }}</mark
    >{{ parts.after }}</span
  >
  <span v-else>{{ text }}</span>
</template>
