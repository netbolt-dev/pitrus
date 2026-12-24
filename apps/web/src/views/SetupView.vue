<script setup lang="ts">
// The first account: the setup token and a passkey, first step of the first visit. The same passkey seals the keys of
// the account, or a passphrase asked for in place when it cannot (docs/adr/0054); the recovery codes go with the
// master key into the rescue file of the next page. Without a token on the server, the
// form stays in sight, inactive, under what to do. A reinstallation goes to the restore of Pitrus instead.
import type { PrivateKey } from "@pitrus/core";
import { computed, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import FirstVisitJourney from "../components/FirstVisitJourney.vue";
import NewAccountPassphrase from "../components/NewAccountPassphrase.vue";
import { keepForVisit } from "../first-visit.js";
import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiBanner, UiButton, UiIcon, UiSecretField, UiText, UiTextField } from "../kit/index.js";
import { createAccount, type NewAccount } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const token = useTemplateRef<FieldApi>("token");
const name = ref("");
const busy = ref(false);
const error = ref<ErrorCode>();
/** The account made, whose keys wait for a passphrase: its passkey cannot seal them. Never in the state of Vue. */
let account: NewAccount | undefined;
const passphraseAsked = ref(false);
const missing = computed(() => state.status !== undefined && !state.status.setupTokenConfigured);
/** A wrong token is said under its field; any other failure under the button. */
const tokenError = computed(() =>
  error.value === "invalid_setup_token" ? t("errors.invalid_setup_token") : undefined,
);

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    // The token is read from its field, never kept in the state of Vue, and emptied once it has served.
    const setupToken = token.value?.read().trim() ?? "";
    account = await createAccount(
      () => api.setupOptions(setupToken, name.value),
      (credential) => api.setupVerify(credential),
    );
    token.value?.clear();
    if (account.accountKey === undefined) passphraseAsked.value = true;
    else await done(account.accountKey);
  } catch (failure) {
    error.value = errorCode(failure);
    // The account may exist all the same: the visit then goes on from what is missing.
    await refresh().catch(() => undefined);
    if (state.session !== undefined) await router.push({ name: "overview" });
  } finally {
    busy.value = false;
  }
}

async function protect(passphrase: string): Promise<void> {
  if (account !== undefined) await done(await account.protectWithPassphrase(passphrase));
}

async function done(accountKey: PrivateKey): Promise<void> {
  keepForVisit({ recoveryCodes: account?.recoveryCodes ?? [], accountKey });
  await refresh();
  await router.push({ name: "overview" });
}
/** The variable of the service that holds the setup token: a name, the same in every language. */
const TOKEN_VARIABLE = "PITRUS_SETUP_TOKEN";
</script>

<template>
  <section v-if="passphraseAsked" class="stack" aria-labelledby="passphrase-title">
    <FirstVisitJourney :current="0" />
    <h1 id="passphrase-title">{{ t("keySetup.passphraseTitle") }}</h1>
    <NewAccountPassphrase :protect="protect" />
  </section>
  <section v-else class="stack" aria-labelledby="setup-title">
    <FirstVisitJourney :current="0" />
    <div class="stack-sm">
      <h1 id="setup-title">{{ t("setup.title") }}</h1>
      <p class="lead">{{ t("setup.intro") }}</p>
    </div>
    <UiBanner v-if="missing" tone="err" data-testid="setup-token-missing">
      <UiText text="setup.tokenMissing">
        <template #variable
          ><code class="mono">{{ TOKEN_VARIABLE }}</code></template
        >
      </UiText>
    </UiBanner>
    <form class="form" @submit.prevent="submit">
      <UiSecretField
        ref="token"
        :label="t('setup.tokenLabel')"
        :hint="t('setup.tokenHint')"
        :error="tokenError"
        :disabled="missing"
        required
        mono
      />
      <UiTextField
        v-model="name"
        :label="t('setup.nameLabel')"
        :hint="t('setup.nameHint')"
        :disabled="missing"
        autocomplete="name"
        maxlength="64"
        required
      />
      <ErrorMessage v-if="tokenError === undefined" :code="error" />
      <UiButton type="submit" variant="primary" icon="key" :loading="busy" :disabled="missing" class="wide">
        {{ busy ? t("setup.waiting") : t("setup.submit") }}
      </UiButton>
    </form>
    <RouterLink :to="{ name: 'restore' }" class="link-card" data-testid="restore-link">
      <UiIcon name="restore" :size="16" class="link-card__icon" />
      <span class="link-card__text">
        <strong>{{ t("setup.restoreIntro") }}</strong>
        <span class="muted">{{ t("setup.restoreLink") }}</span>
      </span>
      <UiIcon name="chevronRight" :size="14" class="link-card__icon" />
    </RouterLink>
  </section>
</template>

<style scoped>
.wide {
  width: 100%;
  justify-content: center;
}

.link-card {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 16px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  color: var(--text);
  text-decoration: none;
  font-size: 13px;
}

.link-card:hover {
  background: var(--hover);
}

.link-card__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.link-card__icon {
  flex: none;
  color: var(--muted);
}
</style>
