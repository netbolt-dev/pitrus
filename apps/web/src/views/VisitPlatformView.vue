<script setup lang="ts">
// How Pitrus acts on the platform, third step of the first visit (docs/adr/0057): with a key it keeps, advised, with
// one given each time, or by hand. A key given here is tried on the platform before anything is saved, and sealed in
// this browser for the administrators; it is read from its field and never kept in Vue's state. Coming back to it, an
// unchanged form goes on without a request.
import { computed, onMounted, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode, type PlatformAccessMode, type Settings } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { type FieldCodes, useFieldErrors } from "../components/field-errors.js";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import {
  type FieldApi,
  type RadioOption,
  UiButton,
  UiDisclosure,
  UiRadioGroup,
  UiSecretField,
  UiSpinner,
  UiTextField,
} from "../kit/index.js";
import { savePlatformAccess } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { platformName, refresh } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const keyField = useTemplateRef<FieldApi>("key");
const settings = ref<Settings>();
const keySealed = ref(false);
const mode = ref<PlatformAccessMode>("sealed");
const panelUrl = ref("");
const busy = ref(false);
const error = ref<ErrorCode>();

const CODES: FieldCodes = {
  platform_address_refused: "panelUrl",
  platform_unreachable: "panelUrl",
  outbound_address_refused: "panelUrl",
  outbound_address_in_clear: "panelUrl",
  platform_key_refused: "key",
  wrong_secret: "key",
};
const platform = computed(() => ({ platform: platformName.value }));
const { under, general } = useFieldErrors(error, CODES, () => ({
  panelUrl: t("visit.platform.address", platform.value),
  key: t("visit.platform.key", platform.value),
}));
/** How to make the key on each platform, in its own words (docs/adr/0027), with the rights a procedure needs. */
const KEY_STEPS: Readonly<Record<string, readonly MessageKey[]>> = {
  dokploy: ["platform.dokploy.keyStep1", "platform.dokploy.keyStep2", "platform.dokploy.keyStep3"],
};
const keySteps = computed(() => KEY_STEPS[platformName.value.toLowerCase()] ?? []);

const MODES = [
  ["sealed", "visit.platform.sealed", "visit.platform.sealedText"],
  ["disposable", "visit.platform.disposable", "visit.platform.disposableText"],
  ["manual", "visit.platform.manual", "visit.platform.manualText"],
] as const;
const modes = computed<RadioOption<PlatformAccessMode>[]>(() =>
  MODES.map(([value, label, hint]) => ({
    value,
    label: t(label),
    hint: t(hint, platform.value),
    ...(value === "sealed" ? { note: t("visit.account.advised") } : {}),
  })),
);
const facts = computed(() => [
  { title: t("visit.purpose"), text: t("visit.platform.purposeText") },
  { title: t("visit.when"), text: t("visit.platform.whenText") },
  { title: t("visit.platform.noKey"), text: t("visit.platform.noKeyText") },
  { title: t("visit.platform.never"), text: t("visit.platform.neverText") },
]);

/** A key kept is tried now; the other two modes have none to try. */
const submitLabel = computed(() => (mode.value === "sealed" ? t("visit.check") : t("visit.continue")));
/** The address the access goes to: none by hand. */
const address = computed(() => (mode.value === "manual" ? null : panelUrl.value.trim()));
/** The key sealed already serves again: it was sealed for this address, and never goes to another on its own. */
const keyKept = computed(() => {
  const saved = settings.value?.platformAccess;
  return keySealed.value && saved?.mode === "sealed" && saved.panelUrl === address.value;
});

onMounted(async () => {
  try {
    const [loaded, keys] = await Promise.all([api.settings(), api.keys()]);
    mode.value = loaded.platformAccess?.mode ?? "sealed";
    panelUrl.value = loaded.platformAccess?.panelUrl ?? loaded.internalPanelAddress;
    keySealed.value = keys.platformKeySealed;
    settings.value = loaded;
  } catch (failure) {
    error.value = errorCode(failure);
  }
});

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const saved = settings.value?.platformAccess ?? null;
    const key = mode.value === "sealed" ? (keyField.value?.read().trim() ?? "") : "";
    if (key !== "" || saved?.mode !== mode.value || saved.panelUrl !== address.value) {
      await savePlatformAccess(
        { mode: mode.value, panelUrl: address.value, ...(key === "" ? {} : { key }) },
        saved === null,
      );
      keyField.value?.clear();
      await refresh();
    }
    await router.push({ name: "visit-rescue-file" });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VisitPage
    :current="3"
    kind="mandatory"
    :title="t('visit.platform.title', platform)"
    :lead="t('visit.platform.lead', platform)"
    :facts="facts"
  >
    <form v-if="settings" class="form" data-testid="visit-platform" @submit.prevent="submit">
      <UiRadioGroup v-model="mode" :label="t('visit.platform.how', platform)" :options="modes" variant="cards" />
      <UiTextField
        v-if="mode !== 'manual'"
        v-model="panelUrl"
        :label="t('visit.platform.address', platform)"
        :hint="t('visit.platform.addressHint', { ...platform, address: settings.internalPanelAddress })"
        :error="under('panelUrl')"
        type="url"
        inputmode="url"
        autocomplete="url"
        mono
        required
      />
      <template v-if="mode === 'sealed'">
        <UiSecretField
          ref="key"
          :label="t('visit.platform.key', platform)"
          :hint="keyKept ? t('visit.platform.keyKept') : undefined"
          :error="under('key')"
          :kept="keyKept"
          :required="!keyKept"
          mono
        />
        <UiDisclosure v-if="keySteps.length > 0" :label="t('visit.platform.whereToFind')">
          <ol class="key-steps">
            <li v-for="step in keySteps" :key="step">{{ t(step) }}</li>
          </ol>
        </UiDisclosure>
      </template>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">
          {{ submitLabel }}
        </UiButton>
        <UiButton variant="ghost" :to="{ name: 'visit-storage' }">{{ t("visit.back") }}</UiButton>
      </div>
    </form>
    <ErrorMessage v-else-if="error" :code="error" />
    <UiSpinner v-else :label="t('app.loading')" />
  </VisitPage>
</template>

<style scoped>
.key-steps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding-left: 20px;
  font-size: 14px;
  line-height: 21px;
  color: var(--muted);
}
</style>
