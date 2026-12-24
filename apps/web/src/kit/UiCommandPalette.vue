<script setup lang="ts">
// Command palette. Rule: Cmd+K or Ctrl+K everywhere: a database, a page, an action. Empty, it offers the recent
// ones; arrows, Enter, Escape. It never holds the only way to an action: each command is also on its page.
// Patterns: cmdk, Linear, Vercel, Raycast.
import {
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  ListboxContent,
  ListboxFilter,
  ListboxGroup,
  ListboxGroupLabel,
  ListboxItem,
  ListboxRoot,
} from "reka-ui";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { useTexts } from "../i18n/index.js";
import { findMatch } from "./match.js";
import type { Command } from "./types.js";
import UiHighlight from "./UiHighlight.vue";
import UiIcon from "./UiIcon.vue";
import UiKbd from "./UiKbd.vue";

const props = withDefaults(defineProps<{ commands: Command[]; recent?: string[] }>(), { recent: () => [] });
const open = defineModel<boolean>("open", { default: false });
const { t, locale } = useTexts();
const query = ref("");

const groups = computed(() => {
  const found =
    query.value.trim() === ""
      ? [
          ...props.recent
            .map((id) => props.commands.find((command) => command.id === id))
            .filter((command) => command !== undefined)
            .map((command) => ({ ...command, group: t("kit.commandRecent") })),
          ...props.commands.filter((command) => !props.recent.includes(command.id)),
        ]
      : props.commands.filter((command) => findMatch(command.label, query.value, locale.value) !== undefined);
  const byGroup = new Map<string, Command[]>();
  for (const command of found) {
    byGroup.set(command.group, [...(byGroup.get(command.group) ?? []), command]);
  }
  return [...byGroup];
});

function run(command: Command): void {
  open.value = false;
  query.value = "";
  command.run();
}

function onKey(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    open.value = !open.value;
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal v-if="open">
      <DialogOverlay class="ui-overlay" />
      <DialogContent class="ui-dialog ui-palette" :aria-describedby="undefined">
        <DialogTitle class="visually-hidden">{{ t("kit.commandTitle") }}</DialogTitle>
        <ListboxRoot
          class="ui-palette__root"
          highlight-on-hover
          @update:model-value="(command) => run(command as Command)"
        >
          <div class="ui-palette__search">
            <UiIcon name="search" :size="16" class="subtle" />
            <ListboxFilter
              v-model="query"
              class="ui-palette__input"
              auto-focus
              :placeholder="t('kit.commandPlaceholder')"
              :aria-label="t('kit.commandPlaceholder')"
            />
            <UiKbd :keys="[t('kit.escapeKey')]" />
          </div>
          <ListboxContent class="ui-palette__list" :aria-label="t('kit.commandTitle')">
            <p v-if="groups.length === 0" class="ui-combobox__empty">{{ t("kit.noResults") }}</p>
            <ListboxGroup v-for="[group, entries] in groups" :key="group" class="ui-palette__group">
              <ListboxGroupLabel class="ui-palette__label">{{ group }}</ListboxGroupLabel>
              <ListboxItem v-for="command in entries" :key="command.id" :value="command" class="ui-option">
                <UiHighlight class="ui-option__label" :text="command.label" :query="query" />
                <span v-if="command.meta" class="ui-option__meta">{{ command.meta }}</span>
              </ListboxItem>
            </ListboxGroup>
          </ListboxContent>
        </ListboxRoot>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.ui-palette {
  top: 15vh;
  width: min(560px, calc(100vw - 32px));
  padding: 0;
  gap: 0;
  transform: translateX(-50%);
}

.ui-palette__search {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 48px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line);
}

.ui-palette__input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 14px;
  outline: none;
}

.ui-palette__list {
  max-height: 360px;
  overflow-y: auto;
  padding: 6px;
}

.ui-palette__label {
  padding: 8px 8px 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}
</style>
