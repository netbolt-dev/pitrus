<script setup lang="ts">
// Disclosure. Rule: options that few people need, closed by default, under a label that says what they hold
// ("Advanced options"). Never what the task needs to succeed, never a warning: those stay in sight. It takes the place
// of details and summary, which screens do not write. "reveal" is a way out that few people take, across the form
// (a lost passkey): a sentence (`lead`) and the label as a link, the chevron at the right; once open, the row gives
// its place to what it held, and the focus goes to its first field. Patterns: WAI-ARIA APG Disclosure, GOV.UK
// Details, NN/g Progressive disclosure.
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from "reka-ui";
import { nextTick, useTemplateRef, watch } from "vue";

import UiIcon from "./UiIcon.vue";

const props = withDefaults(defineProps<{ label: string; variant?: "plain" | "reveal"; lead?: string | undefined }>(), {
  variant: "plain",
  lead: undefined,
});
const open = defineModel<boolean>("open", { default: false });
const content = useTemplateRef<{ $el: HTMLElement }>("content");
const trigger = useTemplateRef<{ $el: HTMLElement }>("trigger");

const FIELDS = "input:not([type='hidden']):not(:disabled), textarea:not(:disabled)";

// A revealed row hides itself: the focus goes to what it opened, and back to the row when that closes.
watch(open, async (now) => {
  if (props.variant !== "reveal") return;
  await nextTick();
  if (now) {
    content.value?.$el.querySelector<HTMLElement>(FIELDS)?.focus();
  } else {
    trigger.value?.$el.focus();
  }
});
</script>

<template>
  <CollapsibleRoot v-model:open="open" :class="['ui-disclosure', `ui-disclosure--${variant}`]">
    <CollapsibleTrigger v-if="variant === 'reveal'" v-show="!open" ref="trigger" class="ui-disclosure__row">
      <span
        ><span v-if="lead" class="ui-disclosure__lead">{{ lead }} </span
        ><span class="ui-disclosure__link">{{ label }}</span></span
      >
      <UiIcon name="chevronDown" :size="14" class="ui-disclosure__row-chevron" />
    </CollapsibleTrigger>
    <CollapsibleTrigger v-else class="ui-disclosure__trigger">
      <UiIcon name="chevronRight" :size="14" class="ui-disclosure__chevron" />
      {{ label }}
    </CollapsibleTrigger>
    <CollapsibleContent ref="content" class="ui-disclosure__content">
      <slot />
    </CollapsibleContent>
  </CollapsibleRoot>
</template>

<style>
.ui-disclosure__trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 6px 0 2px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.ui-disclosure__trigger:hover {
  background: var(--hover);
}

.ui-disclosure__chevron {
  color: var(--muted);
  transition: transform 120ms ease;
}

.ui-disclosure__trigger[data-state="open"] .ui-disclosure__chevron {
  transform: rotate(90deg);
}

.ui-disclosure__content {
  padding: 12px 0 0 22px;
}

.ui-disclosure__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.ui-disclosure__link {
  color: var(--accent-text);
}

.ui-disclosure__row:hover .ui-disclosure__link {
  text-decoration: underline;
}

.ui-disclosure__row-chevron {
  flex: none;
  color: var(--muted);
}

.ui-disclosure--reveal .ui-disclosure__content {
  padding: 0;
}
</style>
