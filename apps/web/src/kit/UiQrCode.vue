<script setup lang="ts">
// A QR code, drawn in this browser from its text. Rule: for a text another device reads with its camera, such as the
// address of a TOTP; always beside the same text written out, for whoever has only this device. Dark on white in both
// themes, with its quiet zone: many applications read no inverted code. Patterns: Geist, Apple HIG.
import { computed } from "vue";

import { qrCode } from "./qr.js";

const props = withDefaults(defineProps<{ text: string; label: string; size?: number }>(), { size: 184 });
/** The quiet zone the standard asks for around the code, in modules. */
const QUIET = 4;
const grid = computed(() => qrCode(props.text));
const side = computed(() => grid.value.length + 2 * QUIET);
/** One path of the dark modules, each run of a row in one stroke. */
const path = computed(() =>
  grid.value
    .flatMap((row, y) =>
      row.flatMap((dark, x) => {
        if (!dark || row[x - 1] === true) return [];
        const end = row.findIndex((module, column) => column > x && !module);
        const width = (end === -1 ? row.length : end) - x;
        return [`M${String(x + QUIET)} ${String(y + QUIET)}h${String(width)}v1h-${String(width)}z`];
      }),
    )
    .join(""),
);
</script>

<template>
  <svg
    class="ui-qr"
    role="img"
    :aria-label="label"
    :width="size"
    :height="size"
    :viewBox="`0 0 ${side} ${side}`"
    shape-rendering="crispEdges"
  >
    <path fill="#ffffff" :d="`M0 0h${side}v${side}h-${side}z`" />
    <path fill="#000000" :d="path" />
  </svg>
</template>

<style>
.ui-qr {
  flex: none;
  max-width: 100%;
  height: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
</style>
