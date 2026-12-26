<script setup lang="ts">
// One's own account: the passkeys, the account key and what unlocks it, the recovery codes, and, as a last resort,
// a new account key. The passphrase and the new recovery codes open in dialogs; replacing the key types a word.
import { ageStreamEncryption } from "@pitrus/core";
import { computed, onMounted, ref, useTemplateRef } from "vue";

import { api, type AccountDetails, ApiFailure, type ErrorCode, type KeysOverview, type PasskeyInfo } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { PassphraseFieldsApi } from "../components/exposed.js";
import PassphraseFields from "../components/PassphraseFields.vue";
import RecoveryCodeList from "../components/RecoveryCodeList.vue";
import { useTexts } from "../i18n/index.js";
import {
  UiButton,
  UiCheckbox,
  UiConfirmDialog,
  UiCopyValue,
  UiDialog,
  UiIcon,
  UiPageHeader,
  UiSection,
  UiStatus,
} from "../kit/index.js";
import { fingerprint } from "../keys/fingerprint.js";
import { letPasskeyUnlock, setPassphrase } from "../keys/flows.js";
import { confirmation, resetAccountKey } from "../keys/unlock.js";
import { createPasskey, errorCode } from "../passkeys.js";
import { state } from "../session.js";

const { t, dateTime } = useTexts();
const account = ref<AccountDetails>();
const busy = ref(false);
const error = ref<ErrorCode>();
const added = ref(false);
const replaced = ref(false);
const recoveryCodes = ref<string[]>();
const keys = ref<KeysOverview["accountKey"]>(null);
/** The fingerprint of the account's public key: no secret, read aloud to another administrator. */
const ownFingerprint = ref<string>();
/** What the last action did, for its message. */
const notice = ref<
  "passkeyRemoved" | "unlockAdded" | "passphraseSaved" | "passphraseRemoved" | "resetDone" | undefined
>();
const NOTICES = {
  passkeyRemoved: "account.passkeyRemoved",
  unlockAdded: "account.unlockAdded",
  passphraseSaved: "account.passphraseSaved",
  passphraseRemoved: "account.passphraseRemoved",
  resetDone: "account.resetDone",
} as const;
const noticeText = computed(() => (notice.value === undefined ? "" : t(NOTICES[notice.value])));
const editingPassphrase = ref(false);
const passphraseReady = ref(false);
const resetting = ref(false);
const resetWithPassphrase = ref(false);
const resetReady = ref(false);
/** The new recovery codes are kept: their dialog may close. */
const codesKept = ref(false);
const passphraseFields = useTemplateRef<PassphraseFieldsApi>("passphrase");
const resetFields = useTemplateRef<PassphraseFieldsApi>("reset-passphrase");

async function load(): Promise<void> {
  try {
    [account.value, keys.value] = await Promise.all([
      api.account(),
      api.keys().then((overview) => overview.accountKey),
    ]);
    ownFingerprint.value = keys.value === null ? undefined : await fingerprint(keys.value.publicKey);
  } catch (failure) {
    error.value = errorCode(failure);
  }
}

function unlocks(passkey: PasskeyInfo): boolean {
  return keys.value?.passkeys.includes(passkey.id) === true;
}

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  added.value = false;
  replaced.value = false;
  notice.value = undefined;
  try {
    await action();
    await load();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

function addPasskey(): Promise<void> {
  return run(async () => {
    // Who signed in with a recovery code has lost their passkeys: the server lets them add one for a short while.
    const token = state.session?.method === "recovery_code" ? undefined : await confirmation("passkeyAdded");
    await api.passkeyVerify(await createPasskey(api.passkeyOptions), token);
    added.value = true;
  });
}

function replaceRecoveryCodes(): Promise<void> {
  return run(async () => {
    recoveryCodes.value = (await api.replaceRecoveryCodes(await confirmation("recoveryCodes"))).recoveryCodes;
    codesKept.value = false;
    replaced.value = true;
  });
}

function removePasskey(passkey: PasskeyInfo): Promise<void> {
  return run(async () => {
    await api.removePasskey(passkey.id, await confirmation("passkeyRemoval"));
    notice.value = "passkeyRemoved";
  });
}

function letUnlock(passkey: PasskeyInfo): Promise<void> {
  return run(async () => {
    await letPasskeyUnlock(state.installation?.rpId ?? location.hostname, passkey);
    notice.value = "unlockAdded";
  });
}

function savePassphrase(): Promise<void> {
  return run(async () => {
    await setPassphrase(passphraseFields.value?.read() ?? "", keys.value?.passphrase === true);
    passphraseFields.value?.clear();
    editingPassphrase.value = false;
    notice.value = "passphraseSaved";
  });
}

function removePassphrase(): Promise<void> {
  return run(async () => {
    await api.removeUnlockMethod("passphrase", await confirmation("passphrase"));
    notice.value = "passphraseRemoved";
  });
}

function reset(typed: string): Promise<void> {
  return run(async () => {
    if (typed.trim().toLowerCase() !== t("account.resetWord")) {
      throw new ApiFailure("confirmation_mismatch");
    }
    try {
      await resetAccountKey(
        () => ageStreamEncryption.generateKeyPair(),
        () => {
          if (!resetWithPassphrase.value) {
            return undefined;
          }
          return resetFields.value?.read() ?? "";
        },
      );
    } catch (failure) {
      if (
        failure instanceof ApiFailure &&
        (failure.code === "prf_unavailable" || failure.code === "new_password_needed")
      ) {
        resetWithPassphrase.value = true;
      }
      throw failure;
    }
    resetFields.value?.clear();
    resetWithPassphrase.value = false;
    resetting.value = false;
    notice.value = "resetDone";
  });
}

onMounted(load);
</script>

<template>
  <UiPageHeader :title="t('account.title')" :subtitle="state.session?.account.name" />
  <ErrorMessage v-if="!resetting && !editingPassphrase" :code="error" />
  <UiSection :title="t('account.passkeysTitle')" :description="t('account.addPasskeyHint')">
    <div class="stack">
      <ul v-if="account" class="passkeys" data-testid="passkeys">
        <li v-for="passkey in account.passkeys" :key="passkey.id" class="passkey">
          <span class="passkey__icon" aria-hidden="true"><UiIcon name="key" :size="14" /></span>
          <span class="passkey__main">
            <span class="passkey__title">{{
              t("account.passkeyCreated", { created: dateTime(passkey.createdAt) })
            }}</span>
            <span class="small subtle">
              {{
                passkey.lastUsedAt
                  ? t("account.passkeyUsed", { used: dateTime(passkey.lastUsedAt) })
                  : t("account.passkeyNeverUsed")
              }}
            </span>
          </span>
          <UiStatus v-if="unlocks(passkey)">{{ t("account.unlocksKeys") }}</UiStatus>
          <UiButton v-else-if="keys" variant="ghost" size="sm" :disabled="busy" @click="letUnlock(passkey)">
            {{ t("account.letUnlock") }}
          </UiButton>
          <UiButton
            v-if="account.passkeys.length > 1"
            variant="ghost"
            size="sm"
            :disabled="busy"
            @click="removePasskey(passkey)"
          >
            {{ t("account.removePasskey") }}
          </UiButton>
        </li>
      </ul>
      <p v-if="notice === 'passkeyRemoved' || notice === 'unlockAdded'" class="small" role="status">
        {{ noticeText }}
      </p>
      <p v-if="added" class="small" role="status">{{ t("account.passkeyAdded") }}</p>
      <div class="actions">
        <UiButton icon="plus" :disabled="busy" @click="addPasskey">{{ t("account.addPasskey") }}</UiButton>
      </div>
    </div>
  </UiSection>

  <UiSection v-if="keys" :title="t('account.keysTitle')" :description="t('account.keysIntro')">
    <div class="stack">
      <div v-if="ownFingerprint" class="stack-sm">
        <span class="ui-field__label">{{ t("account.fingerprintLabel") }}</span>
        <span class="fingerprint">
          <UiCopyValue
            :label="t('account.fingerprintLabel')"
            :value="ownFingerprint"
            variant="inline"
            data-testid="own-fingerprint"
          />
        </span>
        <p class="subtle small">{{ t("account.fingerprintHint") }}</p>
      </div>
      <div class="line">
        <UiStatus :tone="keys.passphrase ? 'ok' : 'none'" data-testid="passphrase-state">
          {{ keys.passphrase ? t("account.passphraseSet") : t("account.passphraseNone") }}
        </UiStatus>
        <span class="actions">
          <template v-if="keys.passphrase">
            <UiButton size="sm" :disabled="busy" @click="editingPassphrase = true">
              {{ t("account.changePassphrase") }}
            </UiButton>
            <UiButton variant="ghost" size="sm" :disabled="busy" @click="removePassphrase">
              {{ t("account.removePassphrase") }}
            </UiButton>
          </template>
          <UiButton v-else size="sm" :disabled="busy" @click="editingPassphrase = true">
            {{ t("account.setPassphrase") }}
          </UiButton>
        </span>
      </div>
      <p v-if="notice === 'passphraseSaved' || notice === 'passphraseRemoved'" class="small" role="status">
        {{ noticeText }}
      </p>
      <p class="subtle small">{{ t("account.confirmHint") }}</p>
    </div>
  </UiSection>

  <UiSection :title="t('account.recoveryTitle')" :description="t('account.replaceRecoveryHint')">
    <div class="stack">
      <div class="line">
        <UiStatus v-if="account" :tone="account.recoveryCodesLeft > 2 ? 'ok' : 'warn'">
          {{ t("account.recoveryLeft", { count: account.recoveryCodesLeft }) }}
        </UiStatus>
        <UiButton size="sm" :disabled="busy" @click="replaceRecoveryCodes">{{ t("account.replaceRecovery") }}</UiButton>
      </div>
      <p v-if="replaced && !recoveryCodes" class="small" role="status">{{ t("account.recoveryReplaced") }}</p>
    </div>
  </UiSection>

  <UiSection v-if="keys" :title="t('account.resetTitle')" :description="t('account.resetIntro')">
    <div class="last-resort">
      <p class="small muted">{{ t("account.resetHint") }}</p>
      <UiButton variant="danger" size="sm" :disabled="busy" @click="resetting = true">
        {{ t("account.resetOpen") }}
      </UiButton>
    </div>
    <p v-if="notice === 'resetDone'" class="small" role="status">{{ t("account.resetDone") }}</p>
  </UiSection>

  <UiDialog
    v-model:open="editingPassphrase"
    :title="t('keySetup.passphraseTitle')"
    :description="t('account.passphraseIntro')"
  >
    <form id="account-passphrase" class="form" @submit.prevent="savePassphrase">
      <PassphraseFields ref="passphrase" name="account-passphrase" @ready="passphraseReady = $event" />
      <ErrorMessage :code="error" />
    </form>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="editingPassphrase = false">{{ t("kit.cancel") }}</UiButton>
      <UiButton type="submit" form="account-passphrase" variant="primary" :loading="busy" :disabled="!passphraseReady">
        {{ t("account.passphraseSubmit") }}
      </UiButton>
    </template>
  </UiDialog>

  <UiDialog
    :open="recoveryCodes !== undefined"
    :title="t('account.newCodesTitle')"
    :description="t('account.newCodesIntro')"
    :dismissable="false"
  >
    <div v-if="recoveryCodes" class="stack">
      <RecoveryCodeList :codes="recoveryCodes" />
      <UiCheckbox v-model="codesKept" :label="t('recoveryCodes.confirm')" />
    </div>
    <template #actions>
      <UiButton variant="primary" :disabled="!codesKept" @click="recoveryCodes = undefined">
        {{ t("account.newCodesDone") }}
      </UiButton>
    </template>
  </UiDialog>

  <UiConfirmDialog
    v-model:open="resetting"
    :title="t('account.resetDialogTitle')"
    :description="t('account.resetDialogIntro')"
    :name="t('account.resetWord')"
    :confirm-label="t('account.reset')"
    :busy="busy"
    @confirm="reset"
  >
    <div v-if="resetWithPassphrase || error" class="stack-sm reset-extra">
      <ErrorMessage :code="error" />
      <PassphraseFields
        v-if="resetWithPassphrase"
        ref="reset-passphrase"
        name="reset-passphrase"
        @ready="resetReady = $event"
      />
    </div>
  </UiConfirmDialog>
</template>

<style scoped>
.passkeys {
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  list-style: none;
}

.passkey {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 12px 14px;
}

.passkey + .passkey {
  border-top: 1px solid var(--line);
}

.passkey__icon {
  display: grid;
  width: 32px;
  height: 32px;
  flex: none;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  color: var(--muted);
}

.passkey__main {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  gap: 2px;
}

.passkey__title {
  font-size: 14px;
  font-weight: 500;
}

.fingerprint {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 17px;
}

.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.last-resort {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--err) 45%, transparent);
  border-radius: var(--radius-lg);
}

.last-resort p {
  flex: 1 1 280px;
}

.reset-extra {
  margin-bottom: 12px;
}
</style>
