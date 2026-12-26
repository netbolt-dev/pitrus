<script setup lang="ts">
// The ways in of one's own account (docs/adr/0057): each with what can be done to it, and the protection they give
// together, that of the weakest. The last one is never removed: another is added first.
import { computed, onMounted, ref } from "vue";

import { type AccountDetails, api, type ErrorCode, type KeysOverview, type PasskeyInfo } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { NOTICES, type SecurityNotice, takeNotice } from "../components/security/notice.js";
import SecurityPage from "../components/security/SecurityPage.vue";
import WaysProtection from "../components/security/WaysProtection.vue";
import { passkeyName } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiIcon, UiSkeleton } from "../kit/index.js";
import { letPasskeyUnlock, removePasskey, removePassword, removeTotp } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t, date } = useTexts();
const account = ref<AccountDetails>();
const keys = ref<KeysOverview>();
const notice = ref<SecurityNotice | undefined>(takeNotice());
const busy = ref(false);
const error = ref<ErrorCode>();

const several = computed(
  () => account.value !== undefined && account.value.waysIn.passkeys + Number(account.value.waysIn.password) > 1,
);
const passwordName = computed(() =>
  account.value?.waysIn.totp === true ? t("security.ways.totp") : t("security.ways.password"),
);

async function load(): Promise<void> {
  [account.value, keys.value] = await Promise.all([api.account(), api.keys()]);
}

async function run(action?: () => Promise<SecurityNotice>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    if (action !== undefined) {
      notice.value = undefined;
      notice.value = await action();
      await refresh();
    }
    await load();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
onMounted(() => run());

function details(passkey: PasskeyInfo): string {
  const added = date(passkey.createdAt);
  return passkey.lastUsedAt === null
    ? t("security.ways.passkeyAdded", { date: added })
    : t("security.ways.passkeyUsed", { date: added, used: date(passkey.lastUsedAt) });
}

/** A passkey that signs in, while something else opens the backups. */
function closed(passkey: PasskeyInfo): boolean {
  const accountKey = keys.value?.accountKey;
  return accountKey != null && !accountKey.passkeys.includes(passkey.id);
}

const letOpen = (passkey: PasskeyInfo) =>
  run(async () => {
    await letPasskeyUnlock(state.installation?.rpId ?? location.hostname, passkey);
    return "nowOpens";
  });
const removeOne = (passkey: PasskeyInfo) =>
  run(async () => {
    await removePasskey(passkey.id);
    return "removed";
  });
const dropPassword = () =>
  run(async () => {
    await removePassword();
    return "removed";
  });
const turnOff = () =>
  run(async () => {
    await removeTotp();
    return "totpOff";
  });
</script>

<template>
  <SecurityPage :title="t('security.ways.title')" :lead="t('security.ways.lead')">
    <p v-if="notice" class="notice" role="status" data-testid="security-notice">
      <UiIcon name="check" :size="16" class="notice__tick" />{{ t(NOTICES[notice]) }}
    </p>
    <ErrorMessage :code="error" />
    <template v-if="account && keys">
      <ul class="ways">
        <li v-for="passkey in account.passkeys" :key="passkey.id" class="way" data-testid="passkey">
          <UiIcon name="key" :size="20" class="way__icon" />
          <div class="way__words">
            <h2 class="way__name">{{ passkeyName(t, passkey) }}</h2>
            <p class="small muted">{{ details(passkey) }}</p>
            <p v-if="closed(passkey)" class="small muted">{{ t("security.ways.signsInOnly") }}</p>
          </div>
          <div class="actions">
            <UiButton v-if="closed(passkey)" size="sm" :disabled="busy" @click="letOpen(passkey)">
              {{ t("security.ways.letOpen") }}
            </UiButton>
            <UiButton
              v-if="several"
              variant="ghost"
              size="sm"
              :disabled="busy"
              :aria-label="t('security.ways.removeNamed', { way: passkeyName(t, passkey) })"
              @click="removeOne(passkey)"
            >
              {{ t("security.ways.remove") }}
            </UiButton>
          </div>
        </li>
        <li v-if="account.waysIn.password" class="way" data-testid="password">
          <UiIcon name="lock" :size="20" class="way__icon" />
          <div class="way__words">
            <h2 class="way__name">{{ passwordName }}</h2>
            <p v-if="account.passwordSince" class="small muted">
              {{ t("security.ways.passwordSince", { date: date(account.passwordSince) }) }}
            </p>
          </div>
          <div class="actions">
            <UiButton size="sm" :to="{ name: 'security-password' }">{{ t("security.ways.changePassword") }}</UiButton>
            <UiButton size="sm" :to="{ name: 'security-totp' }">
              {{ account.waysIn.totp ? t("security.ways.changePhone") : t("security.ways.turnOnTotp") }}
            </UiButton>
            <UiButton v-if="account.waysIn.totp" variant="ghost" size="sm" :disabled="busy" @click="turnOff">
              {{ t("security.ways.turnOffTotp") }}
            </UiButton>
            <UiButton
              v-if="several"
              variant="ghost"
              size="sm"
              :disabled="busy"
              :aria-label="t('security.ways.removeNamed', { way: passwordName })"
              @click="dropPassword"
            >
              {{ t("security.ways.remove") }}
            </UiButton>
          </div>
        </li>
      </ul>
      <p v-if="!several" class="small muted">{{ t("security.ways.onlyOne") }}</p>
      <div class="actions">
        <UiButton variant="primary" icon="plus" :to="{ name: 'security-add' }">{{ t("security.ways.add") }}</UiButton>
        <UiButton variant="ghost" :to="{ name: 'security' }">{{ t("security.backToSecurity") }}</UiButton>
      </div>
    </template>
    <UiSkeleton v-else-if="!error" :lines="5" />
    <template v-if="account" #aside>
      <WaysProtection :ways="account.waysIn" />
    </template>
  </SecurityPage>
</template>

<style scoped>
.notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.notice__tick {
  flex: none;
  margin-top: 3px;
  color: var(--ok);
}

.ways {
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--line);
  list-style: none;
}

.way {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px;
  padding: 16px 0;
  border-bottom: 1px solid var(--line);
}

.way__icon {
  flex: none;
  margin-top: 1px;
  color: var(--muted);
}

.way__words {
  display: flex;
  flex: 1 1 240px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.way__name {
  font-size: 14px;
  line-height: 22px;
}
</style>
