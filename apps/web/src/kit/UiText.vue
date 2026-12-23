<script setup lang="ts">
// A text of the translations with a component in its sentence, such as the name of a variable in a fixed pitch or a
// link: each placeholder of the text named by a slot is filled by that slot, where the translation puts it. Rule: for
// words that must stay as they are inside a translated sentence (a variable, a command, a name); a whole sentence
// stays one text, never pieces glued together, so that every language orders it as it needs.
import { computed, useSlots } from "vue";

import { type MessageKey, useTexts } from "../i18n/index.js";

const props = withDefaults(
  defineProps<{ text: MessageKey; values?: Record<string, string | number>; tag?: "span" | "p" }>(),
  { values: () => ({}), tag: "span" },
);
const slots = useSlots();
const { parts } = useTexts();
const pieces = computed(() => parts(props.text, Object.keys(slots), props.values));
</script>

<template>
  <component :is="tag">
    <template v-for="(part, index) in pieces" :key="index">
      <template v-if="'text' in part">{{ part.text }}</template>
      <slot v-else :name="part.slot" />
    </template>
  </component>
</template>
