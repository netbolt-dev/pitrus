<script setup lang="ts">
// Joining by an invitation (docs/adr/0057): the account, with the way to sign in its owner chooses, then the recovery
// codes, second and last step (views/VisitCodesView.vue). A link without its token, or one that no longer opens (used
// or expired), is said on arrival, as a page of its own.
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { api, ApiFailure, type ErrorCode } from "../api.js";
import type { AccountDoor } from "../components/visit/account-door.js";
import NewAccount from "../components/visit/NewAccount.vue";
import { useTexts } from "../i18n/index.js";
import { UiButton } from "../kit/index.js";
import { refresh } from "../session.js";

const { t } = useTexts();
const router = useRouter();
// The token travels in the fragment of the link, which browsers never send to a server, nor in a Referer.
const token = window.location.hash.slice(1);
const expired = ref(false);
/** Why the link does not open, if it does not. */
const unusable = computed(() => (token === "" ? "missing" : expired.value ? "expired" : undefined));
const linkMissing = computed(() => unusable.value === "missing");

onMounted(async () => {
  if (token === "") return;
  try {
    await api.checkInvitation(token);
  } catch (failure) {
    if (failure instanceof ApiFailure) refused(failure.code);
  }
});

const door: AccountDoor = {
  passkeyOptions: (name) => api.invitationOptions(token, name),
  passkeyVerify: (credential, browserKey) => api.invitationVerify(credential, browserKey),
  passwordOptions: (name, totp) => api.invitationPasswordOptions(token, name, totp),
  passwordVerify: (account) => api.invitationPasswordVerify(account),
};

function refused(code: ErrorCode): void {
  if (code === "invalid_invitation") expired.value = true;
}

async function done(): Promise<void> {
  await refresh();
  // The next page replaces this one: the link has served, and leaves the address and the history.
  await router.replace({ name: "visit-codes" });
}
</script>

<template>
  <section v-if="unusable" class="stack unusable" aria-labelledby="invitation-title" data-testid="invitation-unusable">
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
  <NewAccount v-else :door="door" guest @done="done" @refused="refused" />
</template>

<style scoped>
.unusable {
  max-width: 440px;
  margin: 24px auto 0;
}
</style>
