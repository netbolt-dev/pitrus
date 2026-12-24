<script setup lang="ts">
// Typed confirmation. Rule: for what cannot be undone (switchover, discarding a restored database, deleting backups):
// typing the name of what it touches, each name when it touches several, enables the button, which is red. Nothing else
// asks to type.
// Patterns: GitHub, Geist Destructive Action Modal, Primer.
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "reka-ui";
import { computed, ref, useId, watch } from "vue";

import { useTexts } from "../i18n/index.js";
import UiButton from "./UiButton.vue";

const props = withDefaults(
  defineProps<{
    title: string;
    description?: string | undefined;
    /** The name to type; `names` instead when the gesture touches several, each one typed in its own field. */
    name?: string | undefined;
    names?: readonly string[] | undefined;
    confirmLabel: string;
    busy?: boolean;
  }>(),
  { description: undefined, name: undefined, names: undefined },
);
/**
 * `confirm` gives the name as typed, then every name as typed, for the server to check them again: the dialog alone
 * proves nothing.
 */
const emit = defineEmits<{ confirm: [typed: string, all: string[]] }>();
const open = defineModel<boolean>("open", { default: false });
const { t } = useTexts();
const id = useId();
const asked = computed(() => props.names ?? (props.name === undefined ? [] : [props.name]));
const typed = ref<string[]>([]);
const matches = computed(
  () => asked.value.length > 0 && asked.value.every((name, index) => (typed.value[index] ?? "").trim() === name),
);

watch([open, asked], () => {
  typed.value = asked.value.map(() => "");
});

function confirm(): void {
  if (matches.value) {
    const all = typed.value.map((name) => name.trim());
    emit("confirm", all[0] ?? "", all);
  }
}
</script>

<template>
  <AlertDialogRoot v-model:open="open">
    <AlertDialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </AlertDialogTrigger>
    <AlertDialogPortal v-if="open">
      <AlertDialogOverlay class="ui-overlay" />
      <AlertDialogContent class="ui-dialog" v-bind="description ? {} : { 'aria-describedby': undefined }">
        <AlertDialogTitle class="ui-dialog__title">{{ title }}</AlertDialogTitle>
        <AlertDialogDescription v-if="description" class="ui-dialog__description">
          {{ description }}
        </AlertDialogDescription>
        <slot />
        <form class="stack-sm" @submit.prevent="confirm">
          <template v-for="(each, index) in asked" :key="`${index}-${each}`">
            <label :for="`${id}-${index}`" class="ui-field__label">{{ t("kit.typeToConfirm", { name: each }) }}</label>
            <input
              :id="`${id}-${index}`"
              v-model="typed[index]"
              class="ui-input mono"
              type="text"
              autocomplete="off"
              spellcheck="false"
              autocapitalize="off"
            />
          </template>
          <div class="ui-dialog__actions">
            <AlertDialogCancel as-child>
              <UiButton variant="ghost">{{ t("kit.cancel") }}</UiButton>
            </AlertDialogCancel>
            <UiButton type="submit" variant="danger" :disabled="!matches" :loading="busy">
              {{ confirmLabel }}
            </UiButton>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
