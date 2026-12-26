<script setup lang="ts">
// The first account, first step of the first visit (docs/adr/0057): the setup token, which proves that the server is
// whose person is there, then the account (components/visit/NewAccount.vue). Without a token on the server, the form
// stays in sight, inactive, under what to do.
import { computed, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode } from "../api.js";
import type { AccountDoor } from "../components/visit/account-door.js";
import NewAccount from "../components/visit/NewAccount.vue";
import SetupTokenMissing from "../components/visit/SetupTokenMissing.vue";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { type FieldApi, UiButton, UiSecretField } from "../kit/index.js";
import { platformName, refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const token = useTemplateRef<FieldApi>("token");
const missing = computed(() => state.status !== undefined && !state.status.setupTokenConfigured);
/** Where the token stands on each platform, in its own words (docs/adr/0027). */
const TOKEN_ON_PLATFORM: Readonly<Record<string, MessageKey>> = { dokploy: "platform.dokploy.setupToken" };
const tokenHint = computed(() => t(TOKEN_ON_PLATFORM[platformName.value.toLowerCase()] ?? "setup.tokenHint"));

/** The token is read from its field for each request, never kept in the state of Vue. */
const read = (): string => token.value?.read().trim() ?? "";
const door: AccountDoor = {
  passkeyOptions: (name) => api.setupOptions(read(), name),
  passkeyVerify: (credential, browserKey) => api.setupVerify(credential, browserKey),
  passwordOptions: (name, totp) => api.setupPasswordOptions(read(), name, totp),
  passwordVerify: (account) => api.setupPasswordVerify(account),
};

/** A wrong token is said under its field; any other failure under the button. */
function tokenError(error: ErrorCode | undefined): string | undefined {
  return error === "invalid_setup_token" ? t("errors.invalid_setup_token") : undefined;
}

async function done(): Promise<void> {
  await refresh();
  await router.push({ name: "visit-storage" });
}
</script>

<template>
  <div class="stack">
    <SetupTokenMissing />
    <NewAccount :door="door" :disabled="missing" @done="done">
      <template #proof="{ error }">
        <UiSecretField
          ref="token"
          :label="t('setup.tokenLabel')"
          :hint="tokenHint"
          :error="tokenError(error)"
          :disabled="missing"
          required
          mono
        />
      </template>
      <template #back>
        <UiButton variant="ghost" :to="{ name: 'setup' }">{{ t("visit.back") }}</UiButton>
      </template>
    </NewAccount>
  </div>
</template>
