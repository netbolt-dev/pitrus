<script setup lang="ts">
// Security, a page of the settings about one's own account (docs/adr/0057): how the person gets in and what that is
// worth, a second way in, the rescue file, and when Pitrus asks for the sign-in again, which holds for everyone. What
// few people need is folded at the end; what keeps the backups closed to this account comes first.
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { type AccountDetails, api, type ErrorCode, type KeysOverview, type Settings } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import RescueFileDialog from "../components/RescueFileDialog.vue";
import AccountKeyResetSection from "../components/security/AccountKeyResetSection.vue";
import BackupPasswordSection from "../components/security/BackupPasswordSection.vue";
import OpenWithFileSection from "../components/security/OpenWithFileSection.vue";
import WaysProtection from "../components/security/WaysProtection.vue";
import KeyOpeningSettings from "../components/settings/KeyOpeningSettings.vue";
import StepKind from "../components/visit/StepKind.vue";
import { waysOf, WAYS } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiCopyValue, UiDisclosure, UiPageHeader, UiSection, UiSkeleton, UiStatus } from "../kit/index.js";
import { backupsClosedTo } from "../keys/closed.js";
import { fingerprint } from "../keys/fingerprint.js";
import { errorCode } from "../passkeys.js";
import { refresh, signOut, state } from "../session.js";
import { useTrail } from "../trail.js";

const { t, locale } = useTexts();
const router = useRouter();
useTrail(() => [{ label: t("security.title") }]);

const account = ref<AccountDetails>();
const keys = ref<KeysOverview>();
const settings = ref<Settings>();
/** The fingerprint of the account's public key: no secret, read aloud to another administrator. */
const ownFingerprint = ref<string>();
const error = ref<ErrorCode>();
const makingFile = ref(false);
const done = ref<"file" | "opened">();
const more = ref(false);

const closed = computed(() => keys.value !== undefined && backupsClosedTo(keys.value, state.session?.account.id));
const ways = computed(() => {
  const names = account.value === undefined ? [] : waysOf(account.value.waysIn).map((way) => t(WAYS[way].name));
  return new Intl.ListFormat(locale.value, { type: "conjunction" }).format(names);
});
const count = computed(() =>
  account.value === undefined ? 0 : account.value.waysIn.passkeys + (account.value.waysIn.password ? 1 : 0),
);
/** One password at most: whoever has one is only told to add a passkey. */
const second = computed(() => {
  if (count.value > 1) return t("security.secondDone", { count: count.value });
  return account.value?.waysIn.password === true ? t("security.secondPasskeyText") : t("security.secondText");
});

async function load(): Promise<void> {
  try {
    [account.value, keys.value, settings.value] = await Promise.all([api.account(), api.keys(), api.settings()]);
    const { accountKey } = keys.value;
    ownFingerprint.value = accountKey === null ? undefined : await fingerprint(accountKey.publicKey);
  } catch (failure) {
    error.value = errorCode(failure);
  }
}

onMounted(async () => {
  await load();
  more.value = keys.value?.accountKey?.passphrase === true && account.value?.waysIn.password === false;
});

async function made(): Promise<void> {
  done.value = "file";
  await Promise.all([refresh(), load()]);
}

async function opened(): Promise<void> {
  done.value = "opened";
  await Promise.all([refresh(), load()]);
}

async function lock(): Promise<void> {
  await signOut();
  await router.push({ name: "sign-in" });
}
</script>

<template>
  <UiPageHeader class="head" :title="t('security.title')" :subtitle="t('security.lead')" />
  <ErrorMessage :code="error" />
  <template v-if="account && keys && settings">
    <p v-if="done === 'opened'" role="status">{{ t("security.openedWithFile") }}</p>
    <OpenWithFileSection v-if="closed" :keys="keys" @opened="opened">
      <div v-if="ownFingerprint" class="stack-sm">
        <span class="ui-field__label" aria-hidden="true">{{ t("security.fingerprint") }}</span>
        <UiCopyValue :label="t('security.fingerprint')" :value="ownFingerprint" data-testid="own-fingerprint" />
        <p class="small muted">{{ t("security.fingerprintText") }}</p>
      </div>
    </OpenWithFileSection>
    <UiSection :title="t('security.signIn')">
      <div class="part">
        <div class="part__words stack-sm">
          <p class="part__name" data-testid="own-ways">{{ ways }} <StepKind /></p>
          <WaysProtection :ways="account.waysIn" />
        </div>
        <UiButton size="sm" :to="{ name: 'security-ways' }" data-testid="change-ways">{{
          t("security.change")
        }}</UiButton>
      </div>
    </UiSection>
    <UiSection :title="t('security.second')">
      <div class="part">
        <div class="part__words stack-sm">
          <p v-if="count < 2"><StepKind advised /></p>
          <p class="small muted">{{ second }}</p>
        </div>
        <UiButton size="sm" icon="plus" :to="{ name: 'security-add' }" data-testid="add-way">{{
          t("security.add")
        }}</UiButton>
      </div>
    </UiSection>
    <UiSection id="rescue-file" :title="t('security.file')">
      <div class="part">
        <div class="part__words stack-sm">
          <p class="small muted">{{ t("security.fileText") }}</p>
          <UiStatus :tone="account.recoveryCodesLeft > 2 ? 'ok' : 'warn'">
            {{ t("security.codesLeft", { count: account.recoveryCodesLeft }) }}
          </UiStatus>
          <p v-if="done === 'file'" class="small" role="status">{{ t("security.newFileMade") }}</p>
        </div>
        <UiButton size="sm" @click="makingFile = true">{{ t("security.newFile") }}</UiButton>
      </div>
      <RescueFileDialog v-model:open="makingFile" :keys="keys" @made="made" />
    </UiSection>
    <KeyOpeningSettings :settings="settings" @changed="load" @lock="lock" />
    <UiDisclosure v-if="keys.accountKey" v-model:open="more" :label="t('security.more')" class="more">
      <UiSection v-if="!closed && ownFingerprint" :title="t('security.fingerprint')">
        <UiCopyValue :label="t('security.fingerprint')" :value="ownFingerprint" data-testid="own-fingerprint" />
        <p class="small muted">{{ t("security.fingerprintText") }}</p>
      </UiSection>
      <BackupPasswordSection v-if="!account.waysIn.password" :account-key="keys.accountKey" @changed="load" />
      <AccountKeyResetSection @changed="load" />
    </UiDisclosure>
  </template>
  <UiSkeleton v-else-if="!error" :lines="6" />
</template>

<style scoped>
.head {
  margin-bottom: 24px;
}

.part {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.part__words {
  flex: 1 1 320px;
  max-width: 560px;
}

.part__name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-weight: 600;
}

.more {
  padding-top: 20px;
  border-top: 1px solid var(--line);
}
</style>
