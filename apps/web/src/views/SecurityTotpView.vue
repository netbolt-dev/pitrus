<script setup lang="ts">
// The TOTP of the password (docs/adr/0057): turned on, or moved to another phone, which a code of the former one
// confirms first. The former phone goes on until the first code of the new one is right.
import { computed, ref, shallowRef, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode, type NewTotp } from "../api.js";
import { isCodeError } from "../components/code-error.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { TotpSetupApi } from "../components/exposed.js";
import { waysWith } from "../components/security/notice.js";
import SecurityPage from "../components/security/SecurityPage.vue";
import TotpSetup from "../components/visit/TotpSetup.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton } from "../kit/index.js";
import { startTotp } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
/** Whether the password has a TOTP already, as the page opened: turning it on does not change the words under way. */
const moving = state.installation?.waysIn.totp === true;
const setup = useTemplateRef<TotpSetupApi>("setup");
const totp = shallowRef<NewTotp>();
const busy = ref(false);
const error = ref<ErrorCode>();
const words = computed(() =>
  moving
    ? { title: t("security.newTotp.titleChange"), lead: t("security.newTotp.leadChange") }
    : { title: t("security.newTotp.titleOn"), lead: t("security.newTotp.leadOn") },
);
const facts = computed(() => [
  ...(moving ? [{ title: t("security.newTotp.former"), text: t("security.newTotp.formerText") }] : []),
  { title: t("security.newTotp.password"), text: t("security.newTotp.passwordText") },
  ...(moving ? [{ title: t("security.newTotp.lost"), text: t("security.newTotp.lostText") }] : []),
]);

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
    // The secret waited too long: another one starts with a new confirmation.
    if (error.value === "ceremony_expired") totp.value = undefined;
  } finally {
    busy.value = false;
  }
}

const start = () =>
  run(async () => {
    totp.value = await startTotp();
  });
const submit = () =>
  run(async () => {
    await api.totpVerify(setup.value?.read() ?? "");
    await refresh();
    await router.push(waysWith(moving ? "totpMoved" : "totpOn"));
  });
</script>

<template>
  <SecurityPage below-ways v-bind="words" :facts="facts">
    <div v-if="totp === undefined" class="stack">
      <p>{{ moving ? t("security.newTotp.startChange") : t("security.newTotp.startOn") }}</p>
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton variant="primary" :loading="busy" @click="start">{{ t("security.newTotp.start") }}</UiButton>
        <UiButton variant="ghost" :disabled="busy" :to="{ name: 'security-ways' }">{{ t("kit.cancel") }}</UiButton>
      </div>
    </div>
    <form v-else class="form" data-testid="new-totp" @submit.prevent="submit">
      <TotpSetup ref="setup" :totp="totp" :error="error" />
      <ErrorMessage :code="isCodeError(error) ? undefined : error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">
          {{ moving ? t("security.newTotp.submitChange") : t("security.newTotp.submitOn") }}
        </UiButton>
        <UiButton variant="ghost" :disabled="busy" :to="{ name: 'security-ways' }">{{ t("kit.cancel") }}</UiButton>
      </div>
    </form>
    <template v-if="moving" #aside>
      <RouterLink :to="{ name: 'recover' }" class="small">{{ t("security.newPassword.useFile") }}</RouterLink>
    </template>
  </SecurityPage>
</template>
