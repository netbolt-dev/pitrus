<script setup lang="ts">
// A new password, typed twice (docs/adr/0057): what is wrong with it is said under its field when the form is sent,
// with what to do. Read through take(), never kept in Vue's state. A long one stays easy to choose: no rule of
// composition, only its length and what everyone tries first (keys/password-rules.ts).
import { computed, nextTick, ref, useTemplateRef } from "vue";

import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiSecretField } from "../kit/index.js";
import { passwordFault } from "../keys/password-rules.js";
import type { NewPasswordFieldsApi } from "./exposed.js";

defineProps<{ label: string; hint?: string | undefined; again: string }>();
const { t } = useTexts();
const first = useTemplateRef<FieldApi>("first");
const second = useTemplateRef<FieldApi>("second");
const fault = ref<{ at: "first" | "second"; text: string }>();
const firstError = computed(() => (fault.value?.at === "first" ? fault.value.text : undefined));
const secondError = computed(() => (fault.value?.at === "second" ? fault.value.text : undefined));

function faultOf(password: string, account: { name: string; host: string }): typeof fault.value {
  switch (passwordFault(password, account)) {
    case "too_short":
      return { at: "first", text: t("errors.password_too_short", { count: Array.from(password).length }) };
    case "common":
      return { at: "first", text: t("errors.password_common") };
    case "personal":
      return { at: "first", text: t("errors.password_personal") };
    case undefined:
      return second.value?.read() === password ? undefined : { at: "second", text: t("errors.passwords_differ") };
  }
}

defineExpose({
  take: (account) => {
    const password = first.value?.read() ?? "";
    fault.value = faultOf(password, account);
    if (fault.value === undefined) return password;
    const field = fault.value.at === "first" ? first : second;
    void nextTick(() => field.value?.focus());
    return undefined;
  },
  clear: () => {
    first.value?.clear();
    second.value?.clear();
    fault.value = undefined;
  },
} satisfies NewPasswordFieldsApi);
</script>

<template>
  <UiSecretField ref="first" :label="label" :hint="hint" :error="firstError" autocomplete="new-password" required />
  <UiSecretField ref="second" :label="again" :error="secondError" autocomplete="new-password" required />
</template>
