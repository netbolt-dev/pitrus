<script setup lang="ts">
// The account, first step of the first visit and of an invitation (docs/adr/0057): a name, then one of the three ways to
// sign in, each with its strength, and what it is worth beside the form. A password with TOTP asks for its first code on
// a page of its own; a passkey that cannot decrypt, for a password of the backups. The account is made in one request,
// with what opens its keys. The password lives in the fields and in a variable of this page, never in Vue's state; the
// TOTP secret is shown, so it is.
import { computed, ref, shallowRef, useTemplateRef } from "vue";

import type { ErrorCode, PasswordSetup } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import {
  type FieldApi,
  type RadioOption,
  UiButton,
  UiCopyValue,
  UiQrCode,
  UiRadioGroup,
  UiTextField,
} from "../../kit/index.js";
import { createAccount, createAccountWithPassword, type NewAccount } from "../../keys/flows.js";
import { errorCode } from "../../passkeys.js";
import { refresh, state } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import type { NewPasswordFieldsApi } from "../exposed.js";
import NewPasswordFields from "../NewPasswordFields.vue";
import type { AccountDoor } from "./account-door.js";
import BackupPassword from "./BackupPassword.vue";
import VisitPage from "./VisitPage.vue";
import WayPanel from "./WayPanel.vue";
import { WAY_ORDER, type WayIn, WAYS } from "./ways.js";

const props = defineProps<{ door: AccountDoor; guest?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ done: []; refused: [ErrorCode] }>();
defineSlots<{
  /** What proves the right to an account, before the name: the setup token. */
  proof?: (scope: { error: ErrorCode | undefined }) => unknown;
  back?: () => unknown;
}>();
const { t } = useTexts();

const name = ref("");
const way = ref<WayIn>("passkey");
const page = ref<"form" | "totp" | "backup-password">("form");
const busy = ref(false);
const error = ref<ErrorCode>();
// Not named "password": the template would take the variable below for its ref.
const passwordFields = useTemplateRef<NewPasswordFieldsApi>("newPassword");
const code = useTemplateRef<FieldApi>("code");
/** What the server gave to make the account with a password: its TOTP is on the page. */
const setup = shallowRef<PasswordSetup>();
let password: string | undefined;
let account: NewAccount | undefined;

const options = computed<RadioOption<WayIn>[]>(() =>
  WAY_ORDER.map((value) => ({
    value,
    label: t(WAYS[value].name),
    hint: t(WAYS[value].text),
    aside: { text: t(WAYS[value].strength), ...(WAYS[value].level === 1 ? { tone: "err" as const } : {}) },
    ...(value === "passkey" ? { note: t("visit.account.advised") } : {}),
  })),
);
const SUBMIT = {
  passkey: "visit.account.createPasskey",
  totp: "visit.account.setUpTotp",
  password: "visit.account.create",
} as const;
const nameError = computed(() => (error.value === "name_taken" ? t("errors.name_taken") : undefined));
const codeError = computed(() => (error.value === "totp_refused" ? t("errors.totp_refused") : undefined));
/** What no field of the form says. */
const general = computed(() =>
  (nameError.value ?? codeError.value ?? (error.value === "invalid_setup_token" || undefined))
    ? undefined
    : error.value,
);

const words = computed(() => {
  if (page.value === "totp") {
    return {
      title: t("visit.totp.title"),
      lead: t("visit.totp.lead"),
      facts: [
        { title: t("visit.purpose"), text: t("visit.totp.purposeText") },
        { title: t("visit.when"), text: t("visit.totp.whenText") },
        { title: t("visit.totp.lost"), text: props.guest ? t("visit.totp.lostTextGuest") : t("visit.totp.lostText") },
      ],
    };
  }
  return props.guest
    ? {
        title: t("visit.account.guestTitle"),
        lead: t("visit.account.guestLead"),
        facts: [
          {
            title: t("visit.account.guestPurpose"),
            text: t("visit.account.guestPurposeText", { platform: state.status?.platform ?? "" }),
          },
          { title: t("visit.account.guestCan"), text: t("visit.account.guestCanText") },
        ],
      }
    : {
        title: t("visit.account.title"),
        lead: t("visit.account.lead"),
        facts: [{ title: t("visit.purpose"), text: t("visit.account.purposeText") }],
      };
});

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
    // The code waited too long: the account starts again, with a new secret.
    if (error.value === "ceremony_expired" || error.value === "name_taken") page.value = "form";
    emit("refused", error.value);
    // The account may exist all the same: the visit then goes on from what is missing.
    await refresh().catch(() => undefined);
    if (state.session !== undefined) emit("done");
  } finally {
    busy.value = false;
  }
}

async function withPasskey(): Promise<void> {
  account = await createAccount(
    () => props.door.passkeyOptions(name.value),
    (credential, browserKey) => props.door.passkeyVerify(credential, browserKey),
  );
  if (account.protected) {
    emit("done");
    return;
  }
  await refresh();
  page.value = "backup-password";
}

async function withPassword(chosen: string): Promise<void> {
  const answer = await props.door.passwordOptions(name.value, way.value === "totp");
  if (answer.totp !== null) {
    password = chosen;
    setup.value = answer;
    page.value = "totp";
    return;
  }
  await createAccountWithPassword(answer, chosen, undefined, (made) => props.door.passwordVerify(made));
  finish();
}

async function submit(): Promise<void> {
  if (way.value === "passkey") {
    await run(withPasskey);
    return;
  }
  const chosen = passwordFields.value?.take({ name: name.value, host: location.hostname });
  if (chosen !== undefined) await run(() => withPassword(chosen));
}

function submitCode(): Promise<void> {
  return run(async () => {
    if (setup.value === undefined || password === undefined) return;
    const typed = (code.value?.read() ?? "").replace(/\s/gu, "");
    await createAccountWithPassword(setup.value, password, typed, (made) => props.door.passwordVerify(made));
    finish();
  });
}

function finish(): void {
  password = undefined;
  setup.value = undefined;
  passwordFields.value?.clear();
  emit("done");
}

function backToForm(): void {
  password = undefined;
  setup.value = undefined;
  error.value = undefined;
  page.value = "form";
}

async function protect(passphrase: string): Promise<void> {
  await account?.protectWithPassphrase(passphrase);
}
</script>

<template>
  <BackupPassword v-if="page === 'backup-password'" :guest="guest" :protect="protect" @done="emit('done')" />
  <VisitPage v-else :current="1" kind="mandatory" :guest="guest" v-bind="words">
    <form v-show="page === 'form'" class="form account" data-testid="new-account" @submit.prevent="submit">
      <div class="account__who">
        <slot name="proof" :error="error" />
        <UiTextField
          v-model="name"
          :label="t('setup.nameLabel')"
          :hint="t('visit.account.nameHint')"
          :error="nameError"
          :disabled="disabled"
          autocomplete="username"
          maxlength="64"
          required
        />
      </div>
      <UiRadioGroup
        v-model="way"
        :label="t('visit.account.way')"
        :options="options"
        :disabled="disabled"
        variant="cards"
        class="account__ways"
      />
      <p class="muted">{{ t("visit.account.changeLater") }}</p>
      <div v-if="way !== 'passkey'" class="account__password">
        <NewPasswordFields
          ref="newPassword"
          :label="t('visit.account.passwordLabel')"
          :hint="guest ? t('visit.account.passwordHintGuest') : t('visit.account.passwordHint')"
          :again="t('visit.account.again')"
        />
      </div>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton
          type="submit"
          variant="primary"
          :icon="way === 'passkey' ? 'key' : undefined"
          :loading="busy"
          :disabled="disabled"
        >
          {{ t(SUBMIT[way]) }}
        </UiButton>
        <slot name="back" />
      </div>
    </form>
    <form v-if="page === 'totp' && setup?.totp" class="form" data-testid="new-totp" @submit.prevent="submitCode">
      <ol class="totp">
        <li>{{ t("visit.totp.open") }}</li>
        <li>
          <span>{{ t("visit.totp.scan") }}</span>
          <div class="totp__secret">
            <UiQrCode :text="setup.totp.address" :label="t('visit.totp.qr')" />
            <div class="totp__key">
              <span class="small muted" aria-hidden="true">{{ t("visit.totp.key") }}</span>
              <UiCopyValue :value="setup.totp.secret" :label="t('visit.totp.key')" data-testid="totp-secret" />
            </div>
          </div>
        </li>
        <li>
          <span>{{ t("visit.totp.type") }}</span>
          <div class="totp__code">
            <UiTextField
              ref="code"
              :label="t('visit.totp.code')"
              :error="codeError"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="7"
              mono
              required
            />
          </div>
        </li>
      </ol>
      <ErrorMessage :code="general" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("visit.account.create") }}</UiButton>
        <UiButton variant="ghost" :disabled="busy" @click="backToForm">{{ t("visit.back") }}</UiButton>
      </div>
    </form>
    <template #aside>
      <WayPanel v-if="page === 'form'" :way="way" :guest="guest" />
    </template>
  </VisitPage>
</template>

<style scoped>
.account {
  gap: 20px;
}

.account__who {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
  align-items: start;
  gap: 20px;
}

/* The question of the page, above the choice it asks for. */
.account__ways :deep(.ui-field__label) {
  margin-bottom: 4px;
  font-size: 18px;
  line-height: 26px;
  font-weight: 600;
  color: var(--text);
}

.account__password {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
}

.totp {
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: totp;
}

.totp > li {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-left: 42px;
  font-size: 15px;
  line-height: 24px;
  counter-increment: totp;
}

.totp > li::before {
  position: absolute;
  top: -2px;
  left: 0;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--text);
  color: var(--bg);
  font-size: 13px;
  line-height: 28px;
  font-weight: 600;
  text-align: center;
  content: counter(totp);
}

.totp__secret {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 20px;
}

.totp__key {
  display: flex;
  flex: 1 1 240px;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.totp__code {
  max-width: 220px;
}
</style>
