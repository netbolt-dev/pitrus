<script setup lang="ts">
// A wheel of values, on a phone: five shown, the chosen one framed in the middle; a swipe turns it and chooses the
// value that stops in the frame, a touch chooses the value touched. Rule: on a narrow screen only, where the columns
// of UiTimeField have no room, for a value among a few dozen in order (hours, minutes). A value that cannot be chosen
// is greyed and the wheel never stops on it; one marked carries a dot. The keyboard moves as in a listbox. Patterns:
// Apple HIG Pickers, Material Time picker (input mode).
import { ListboxContent, ListboxItem, ListboxRoot } from "reka-ui";
import { nextTick, onMounted, useTemplateRef, watch } from "vue";

import type { WheelOption } from "./types.js";

const props = defineProps<{ label: string; options: WheelOption[] }>();
const model = defineModel<string | undefined>();
const ROW = 44;
const scroller = useTemplateRef<HTMLElement>("scroller");
let settling: ReturnType<typeof setTimeout> | undefined;
let turning = false;

/** Turns the wheel to the chosen value. */
function centre(smooth: boolean): void {
  const index = props.options.findIndex((option) => option.key === model.value);
  if (scroller.value && index >= 0) {
    turning = true;
    scroller.value.scrollTo({ top: index * ROW, behavior: smooth ? "smooth" : "instant" });
    setTimeout(() => (turning = false), smooth ? 400 : 0);
  }
}

/**
 * Once a swipe stops, chooses the value in the frame, or the nearest one that can be chosen. A swipe while the wheel
 * turns itself is read once the turn is over, not dropped.
 */
function scrolled(): void {
  clearTimeout(settling);
  settling = setTimeout(
    () => {
      const index = Math.round((scroller.value?.scrollTop ?? 0) / ROW);
      const order = props.options
        .map((option, at) => ({ option, distance: Math.abs(at - index) }))
        .filter(({ option }) => option.disabled !== true)
        .sort((a, b) => a.distance - b.distance);
      const found = order[0]?.option;
      if (found !== undefined && found.key !== model.value) model.value = found.key;
      else centre(true);
    },
    turning ? 420 : 140,
  );
}

onMounted(() => {
  void nextTick(() => {
    centre(false);
  });
});
watch([model, () => props.options], () => {
  void nextTick(() => {
    centre(true);
  });
});
</script>

<template>
  <ListboxRoot
    keep-focus-on-value-change
    :model-value="model ?? null"
    class="ui-wheel"
    @update:model-value="(key) => typeof key === 'string' && (model = key)"
  >
    <span class="ui-wheel__frame" aria-hidden="true" />
    <div ref="scroller" class="ui-wheel__scroll" @scroll.passive="scrolled">
      <ListboxContent class="ui-wheel__list" :aria-label="label">
        <ListboxItem
          v-for="option in options"
          :key="option.key"
          :value="option.key"
          :disabled="option.disabled === true && option.key !== model"
          class="ui-wheel__item mono"
        >
          {{ option.label }}
          <span v-if="option.description" class="visually-hidden">, {{ option.description }}</span>
          <span v-if="option.marked" class="ui-wheel__mark" aria-hidden="true" />
        </ListboxItem>
      </ListboxContent>
    </div>
  </ListboxRoot>
</template>

<style>
.ui-wheel {
  position: relative;
  flex: 1;
  min-width: 0;
}

.ui-wheel__frame {
  position: absolute;
  top: 88px;
  right: 0;
  left: 0;
  height: 44px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
  pointer-events: none;
}

.ui-wheel__scroll {
  position: relative;
  height: 220px;
  overflow-y: auto;
  scroll-snap-type: y mandatory;
  scrollbar-width: none;
  mask-image: linear-gradient(to bottom, transparent, #000 30%, #000 70%, transparent);
}

/* Two rows of room above the first value and below the last, so that each can stop in the frame. */
.ui-wheel__list {
  display: flex;
  flex-direction: column;
  padding: 88px 0;
}

.ui-wheel__item {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  height: 44px;
  /* The centre, not the start: the first stop of the start is the first value's top, past the room above it, which
     sent the first two values out of the frame. */
  scroll-snap-align: center;
  font-size: 18px;
  color: var(--muted);
  cursor: pointer;
  outline: none;
}

.ui-wheel__item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.ui-wheel__item[data-state="checked"] {
  font-size: 22px;
  font-weight: 600;
  color: var(--text);
}

.ui-wheel__item[data-disabled] {
  color: color-mix(in srgb, var(--subtle) 45%, transparent);
  cursor: default;
}

.ui-wheel__mark {
  position: absolute;
  right: 16px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--warn);
}
</style>
