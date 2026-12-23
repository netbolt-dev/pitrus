<script setup lang="ts">
// Menu of actions. Rule: for actions, never to choose a value (UiSelect). An ellipsis announces a confirmation; the
// gesture that destroys comes last, apart from the others. The trigger is the default slot (a UiButton), or else a
// button with three dots named by `label`. A sentence under an item says what it does, when the choice between
// gestures needs it (the copy back or the repoint of a restored database). Patterns: WAI-ARIA APG Menu Button.
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "reka-ui";
import { computed } from "vue";

import type { MenuAction } from "./types.js";
import UiIcon from "./UiIcon.vue";
import UiKbd from "./UiKbd.vue";

const props = withDefaults(defineProps<{ label: string; items: MenuAction[]; align?: "start" | "end" }>(), {
  align: "end",
});
const safe = computed(() => props.items.filter((item) => item.danger !== true));
const dangerous = computed(() => props.items.filter((item) => item.danger === true));
</script>

<template>
  <DropdownMenuRoot :modal="false">
    <DropdownMenuTrigger as-child>
      <slot>
        <button type="button" class="ui-icon-button ui-icon-button--bordered" :aria-label="label">
          <UiIcon name="more" :size="16" />
        </button>
      </slot>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent :align="align" :side-offset="4" class="ui-floating ui-menu">
        <DropdownMenuItem
          v-for="item in safe"
          :key="item.label"
          class="ui-option"
          :disabled="item.disabled ?? false"
          @select="item.select()"
        >
          <UiIcon v-if="item.icon" :name="item.icon" :size="14" class="subtle" />
          <span v-if="item.description" class="ui-option__label ui-menu__described">
            <span :class="['ui-menu__label', { 'ui-menu__confirms': item.confirms }]">{{ item.label }}</span>
            <span class="ui-menu__description">{{ item.description }}</span>
          </span>
          <span v-else :class="['ui-option__label', { 'ui-menu__confirms': item.confirms }]">{{ item.label }}</span>
          <UiKbd v-if="item.shortcut" :keys="[item.shortcut]" />
        </DropdownMenuItem>
        <template v-if="dangerous.length > 0">
          <DropdownMenuSeparator class="ui-separator" />
          <DropdownMenuItem
            v-for="item in dangerous"
            :key="item.label"
            class="ui-option ui-menu__danger"
            :disabled="item.disabled ?? false"
            @select="item.select()"
          >
            <UiIcon v-if="item.icon" :name="item.icon" :size="14" />
            <span :class="['ui-option__label', { 'ui-menu__confirms': item.confirms }]">{{ item.label }}</span>
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<style>
/* An action that opens a dialog before it acts says so by an ellipsis, as in desktop menus. */
.ui-menu__confirms::after {
  content: "\2026";
}

.ui-menu {
  min-width: 220px;
}

.ui-menu__described {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 0;
}

.ui-menu__label {
  font-weight: 500;
}

.ui-menu__description {
  max-width: 280px;
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.ui-menu__danger {
  color: var(--err);
}
</style>
