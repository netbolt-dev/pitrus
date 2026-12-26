<script setup lang="ts">
// The alerts, last step of the first visit and the only optional one (docs/adr/0057): where Pitrus writes when a
// backup fails. A trial message says whether the address is the right one. The address is a secret: read from its
// field, never kept in Vue's state.
import { computed, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { type AlertFormat, api, type ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { type FieldCodes, useFieldErrors } from "../components/field-errors.js";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import { type FieldApi, type RadioOption, UiButton, UiRadioGroup, UiSecretField, UiStatus } from "../kit/index.js";
import { lightConfirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const form = useTemplateRef<HTMLFormElement>("form");
const url = useTemplateRef<FieldApi>("url");
const format = ref<AlertFormat>("discord");
const busy = ref<"try" | "save">();
const tried = ref(false);
const error = ref<ErrorCode>();

const CODES: FieldCodes = {
  alert_not_sent: "url",
  outbound_address_refused: "url",
  outbound_address_in_clear: "url",
};
const { under, general } = useFieldErrors(error, CODES, () => ({ url: t("settings.url") }));
const FORMATS = [
  ["discord", "settings.formatDiscord", "visit.alerts.discordText"],
  ["slack", "settings.formatSlack", "visit.alerts.slackText"],
  ["json", "visit.alerts.other", "visit.alerts.otherText"],
] as const;
const formats = computed<RadioOption<AlertFormat>[]>(() =>
  FORMATS.map(([value, label, hint]) => ({ value, label: t(label), hint: t(hint) })),
);
const WHERE = {
  discord: "visit.alerts.discordHint",
  slack: "visit.alerts.slackHint",
  json: "visit.alerts.otherHint",
} as const;
const facts = computed(() => [
  { title: t("visit.purpose"), text: t("visit.alerts.purposeText") },
  { title: t("visit.when"), text: t("visit.alerts.whenText") },
  { title: t("visit.without"), text: t("visit.alerts.withoutText") },
]);

async function run(what: "try" | "save", action: () => Promise<void>): Promise<void> {
  busy.value = what;
  error.value = undefined;
  tried.value = false;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = undefined;
  }
}

const channel = () => ({ format: format.value, url: url.value?.read().trim() ?? "" });

async function tryIt(): Promise<void> {
  if (form.value?.reportValidity() !== true) return;
  await run("try", async () => {
    await api.tryAlertChannel(channel(), await lightConfirmation("alerts"));
    tried.value = true;
  });
}

function save(): Promise<void> {
  return run("save", async () => {
    await api.setAlertChannel(channel(), await lightConfirmation("alerts"));
    url.value?.clear();
    await refresh();
    await router.push({ name: "visit-done" });
  });
}
</script>

<template>
  <VisitPage
    :current="5"
    kind="optional"
    :title="t('visit.alerts.title')"
    :lead="t('visit.alerts.lead')"
    :facts="facts"
  >
    <form ref="form" class="form" data-testid="visit-alerts" @submit.prevent="save">
      <UiRadioGroup v-model="format" :label="t('visit.alerts.whereTo')" :options="formats" variant="cards" />
      <UiSecretField
        ref="url"
        :label="t('settings.url')"
        :hint="t(WHERE[format])"
        :error="under('url')"
        required
        mono
      />
      <div class="actions">
        <UiButton :loading="busy === 'try'" :disabled="busy !== undefined" @click="tryIt">
          {{ t("visit.alerts.try") }}
        </UiButton>
        <UiStatus v-if="tried" tone="ok" role="status" data-testid="alert-tried">
          {{ t("visit.alerts.tried") }}
        </UiStatus>
      </div>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy === 'save'" :disabled="busy !== undefined">
          {{ t("visit.alerts.save") }}
        </UiButton>
        <UiButton variant="ghost" :to="{ name: 'visit-done' }">{{ t("visit.alerts.skip") }}</UiButton>
      </div>
    </form>
  </VisitPage>
</template>
