<script setup lang="ts">
// A new passphrase, typed twice, with what it must meet checked as it is typed. The fields are not bound to Vue's
// state, which its developer tools show: the passphrase is read from them when the form is sent, and they are emptied
// at once. Only whether each criterion is met lives in the state.
import { ref, useTemplateRef } from "vue";

import { ApiFailure } from "../api.js";
import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiCriteria, UiSecretField } from "../kit/index.js";
import { isLongEnough } from "../keys/sealing.js";
import type { PassphraseFieldsApi } from "./exposed.js";

const props = defineProps<{ name: string }>();
const emit = defineEmits<{ ready: [ready: boolean] }>();
const { t } = useTexts();
const first = useTemplateRef<FieldApi>("first");
const second = useTemplateRef<FieldApi>("second");
const long = ref(false);
const same = ref(false);

function check(): void {
  const passphrase = first.value?.read() ?? "";
  long.value = isLongEnough(passphrase);
  same.value = passphrase !== "" && passphrase === (second.value?.read() ?? "");
  emit("ready", long.value && same.value);
}

/** The passphrase typed, checked. @throws {ApiFailure} If it is too short or the two differ. */
function read(): string {
  const passphrase = first.value?.read() ?? "";
  if (!isLongEnough(passphrase)) {
    throw new ApiFailure("passphrase_too_short");
  }
  if (passphrase !== (second.value?.read() ?? "")) {
    throw new ApiFailure("passphrases_differ");
  }
  return passphrase;
}

function clear(): void {
  first.value?.clear();
  second.value?.clear();
  check();
}

defineExpose({ read, clear } satisfies PassphraseFieldsApi);
</script>

<template>
  <div class="stack-sm">
    <UiSecretField
      ref="first"
      :label="t('keySetup.passphraseLabel')"
      autocomplete="new-password"
      required
      :name="`${props.name}-first`"
      @input="check"
    />
    <UiCriteria :items="[{ label: t('keySetup.criterionLength'), met: long }]" />
  </div>
  <div class="stack-sm">
    <UiSecretField
      ref="second"
      :label="t('keySetup.confirmLabel')"
      autocomplete="new-password"
      required
      :name="`${props.name}-second`"
      @input="check"
    />
    <UiCriteria :items="[{ label: t('keySetup.criterionSame'), met: same }]" />
  </div>
</template>
