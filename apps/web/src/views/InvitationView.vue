<script setup lang="ts">
// Joining by an invitation: a name and a passkey, which also seals the keys of the account, or a passphrase when it
// cannot (docs/adr/0054); then the recovery codes, second and last step. A link without its token, or one that no
// longer opens (used or expired), is said on arrival, as a page of its own.
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { api, ApiFailure, type ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import FirstVisitJourney from "../components/FirstVisitJourney.vue";
import NewAccountPassphrase from "../components/NewAccountPassphrase.vue";
import RecoveryCodes from "../components/RecoveryCodes.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiTextField } from "../kit/index.js";
import { createAccount, type NewAccount } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
// The token travels in the fragment of the link, which browsers never send to a server, nor in a Referer.
const token = window.location.hash.slice(1);
const name = ref("");
const busy = ref(false);
const error = ref<ErrorCode>();
const expired = ref(false);
const recoveryCodes = ref<readonly string[]>();
/** The account made, whose keys wait for a passphrase: its passkey cannot seal them. Never in the state of Vue. */
let account: NewAccount | undefined;
const passphraseAsked = ref(false);
/** Why the link does not open, if it does not. */
const unusable = computed(() => (token === "" ? "missing" : expired.value ? "expired" : undefined));

onMounted(async () => {
  if (token === "") return;
  try {
    await api.checkInvitation(token);
  } catch (failure) {
    if (failure instanceof ApiFailure && failure.code === "invalid_invitation") expired.value = true;
  }
});

async function submit(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    account = await createAccount(
      () => api.invitationOptions(token, name.value),
      (credential, browserKey) => api.invitationVerify(credential, browserKey),
    );
    window.history.replaceState(null, "", window.location.pathname);
    if (account.accountKey === undefined) passphraseAsked.value = true;
    else recoveryCodes.value = account.recoveryCodes;
  } catch (failure) {
    error.value = errorCode(failure);
    if (error.value === "invalid_invitation") {
      expired.value = true;
      return;
    }
    // The account may exist all the same: the visit then goes on from what is missing.
    await refresh().catch(() => undefined);
    if (state.session !== undefined) await router.push({ name: "overview" });
  } finally {
    busy.value = false;
  }
}

async function protect(passphrase: string): Promise<void> {
  await account?.protectWithPassphrase(passphrase);
  recoveryCodes.value = account?.recoveryCodes;
  passphraseAsked.value = false;
}

async function done(): Promise<void> {
  await refresh();
  await router.push({ name: "overview" });
}
const linkMissing = computed(() => unusable.value === "missing");
</script>

<template>
  <RecoveryCodes v-if="recoveryCodes" :codes="recoveryCodes" @done="done" />
  <section v-else-if="passphraseAsked" class="stack" aria-labelledby="passphrase-title">
    <FirstVisitJourney :current="0" guest />
    <h1 id="passphrase-title">{{ t("keySetup.passphraseTitle") }}</h1>
    <NewAccountPassphrase :protect="protect" />
  </section>
  <section v-else-if="unusable" class="stack" aria-labelledby="invitation-title" data-testid="invitation-unusable">
    <div class="stack-sm">
      <h1 id="invitation-title">
        {{ linkMissing ? t("invitation.missingTitle") : t("invitation.expiredTitle") }}
      </h1>
      <p class="lead" role="alert">{{ linkMissing ? t("invitation.missing") : t("invitation.expired") }}</p>
    </div>
    <div class="actions">
      <UiButton :to="{ name: 'sign-in' }">{{ t("invitation.haveAccount") }}</UiButton>
    </div>
  </section>
  <section v-else class="stack" aria-labelledby="invitation-title">
    <FirstVisitJourney :current="0" guest />
    <div class="stack-sm">
      <h1 id="invitation-title">{{ t("invitation.title") }}</h1>
      <p class="lead">{{ t("invitation.intro") }}</p>
    </div>
    <form class="form" @submit.prevent="submit">
      <UiTextField
        v-model="name"
        :label="t('setup.nameLabel')"
        :hint="t('setup.nameHint')"
        autocomplete="name"
        maxlength="64"
        required
      />
      <ErrorMessage :code="error" />
      <UiButton type="submit" variant="primary" icon="key" :loading="busy" class="wide">
        {{ busy ? t("setup.waiting") : t("invitation.submit") }}
      </UiButton>
      <p class="subtle small">{{ t("invitation.everyoneAdmin") }}</p>
    </form>
  </section>
</template>

<style scoped>
.wide {
  width: 100%;
  justify-content: center;
}
</style>
