<script setup lang="ts">
// Getting back in, first page (docs/adr/0057): the rescue file, read in this browser. Its codes go to the server,
// which uses one up and signs in; its key stays here, for the next page. Whoever has only codes, or a printed file,
// types one. Codes that no longer do say so, and whether the file was made for another Pitrus.
import { computed, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import type { ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { useRecoverJourney } from "../components/recover-journey.js";
import PairsDiagram from "../components/visit/PairsDiagram.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import {
  type FieldApi,
  type FileDropApi,
  UiBanner,
  UiButton,
  UiDisclosure,
  UiFileDrop,
  UiTextField,
} from "../kit/index.js";
import { addressIn } from "../keys/master-key-file.js";
import { signInWithCodes } from "../keys/recovery.js";
import { errorCode } from "../passkeys.js";
import { refresh } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const journey = useRecoverJourney();
const file = useTemplateRef<FileDropApi>("file");
const code = useTemplateRef<FieldApi>("code");
const typing = ref(false);
const received = ref(false);
const busy = ref(false);
const error = ref<ErrorCode>();
/** The address of the Pitrus the refused file was made for, when it is not this one. */
const elsewhere = ref<string>();
const fileRefused = computed(() => error.value === "invalid_recovery_code" && !typing.value);
const codeError = computed(() =>
  typing.value && (error.value === "invalid_recovery_code" || error.value === "not_a_rescue_file")
    ? t(`errors.${error.value}`)
    : undefined,
);

const pairs = computed(() => [
  {
    from: { title: t("recover.file.codes"), text: t("recover.file.codesText"), icon: "list" as const },
    to: { title: t("recover.file.codesTo"), text: t("recover.file.codesToText") },
  },
  {
    from: { title: t("recover.file.key"), text: t("recover.file.keyText"), icon: "key" as const },
    to: { title: t("recover.file.keyTo"), text: t("recover.file.keyToText") },
  },
]);
const facts = computed(() => [
  { title: t("recover.file.when"), text: t("recover.file.whenText") },
  { title: t("recover.file.others"), text: t("recover.file.othersText") },
  { title: t("recover.file.used"), text: t("recover.file.usedText") },
]);

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  elsewhere.value = undefined;
  const text = typing.value ? (code.value?.read() ?? "") : ((await file.value?.read()) ?? "");
  try {
    await signInWithCodes(text);
    file.value?.clear();
    code.value?.clear();
    await refresh();
    await router.push({ name: "recover-way" });
  } catch (failure) {
    error.value = errorCode(failure);
    const address = addressIn(text);
    elsewhere.value = fileRefused.value && address !== location.origin ? address : undefined;
  } finally {
    busy.value = false;
  }
}

function toggle(open: boolean): void {
  typing.value = open;
  error.value = undefined;
}
</script>

<template>
  <VisitPage
    :current="1"
    :journey="journey"
    :title="t('recover.file.title')"
    :lead="t('recover.file.lead')"
    :facts="facts"
  >
    <PairsDiagram :pairs="pairs" :frame="t('recover.file.name')" />
    <form class="form" data-testid="recover-file" @submit.prevent="submit">
      <UiFileDrop
        v-if="!typing"
        ref="file"
        :label="t('recover.file.name')"
        :hint="t('recover.file.hint')"
        accept=".txt,text/plain"
        @change="(given) => (received = given !== undefined)"
      />
      <UiDisclosure :open="typing" :label="t('recover.file.codesOnly')" @update:open="toggle">
        <UiTextField
          ref="code"
          :label="t('recover.file.code')"
          :hint="t('recover.file.codeHint')"
          :error="codeError"
          mono
          autocomplete="off"
          maxlength="64"
          required
        />
      </UiDisclosure>
      <p v-if="fileRefused" class="ui-field__error" role="alert">{{ t("recover.file.refused") }}</p>
      <ErrorMessage v-else-if="codeError === undefined" :code="error" />
      <UiBanner v-if="elsewhere" tone="info" announce data-testid="other-pitrus">
        {{ t("recover.file.otherPitrus", { address: elsewhere }) }}
      </UiBanner>
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy" :disabled="!typing && !received">
          {{ t("recover.file.submit") }}
        </UiButton>
        <UiButton variant="ghost" :to="{ name: 'lost' }">{{ t("visit.back") }}</UiButton>
      </div>
    </form>
  </VisitPage>
</template>
