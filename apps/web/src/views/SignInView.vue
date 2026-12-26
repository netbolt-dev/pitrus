<script setup lang="ts">
// Sign-in (docs/adr/0057): a passkey, or a name and a password, on the same page, since Pitrus never says which one an
// account has. The code of the TOTP is asked for once the password is right, on a page of its own. Whoever can do
// neither goes to the page that says what gets them back in (views/LostView.vue). The password stays in its field.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { ApiFailure, type ErrorCode } from "../api.js";
import { isCodeError } from "../components/code-error.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiBanner, UiButton, UiSecretField, UiTextField } from "../kit/index.js";
import { signInWithPasskey, signInWithPassword } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const page = ref<"ways" | "code">("ways");
const busy = ref<"passkey" | "password" | "code">();
const name = ref("");
const passkeyError = ref<ErrorCode>();
const passwordError = ref<ErrorCode>();
const codeRefusal = ref<ErrorCode>();
const passwordField = useTemplateRef<FieldApi>("passwordField");
const codeField = useTemplateRef<FieldApi>("codeField");
const codeError = computed(() => (isCodeError(codeRefusal.value) ? t(`errors.${codeRefusal.value}`) : undefined));

/** The sign-in waiting for its code: answered by the page of the code, or given up. */
let waiting: { readonly give: (code: string) => void; readonly giveUp: () => void } | undefined;
/** The person chose another way in: nothing failed. */
class GivenUp extends Error {}

onBeforeUnmount(() => waiting?.giveUp());

async function enter(): Promise<void> {
  await refresh();
  await router.push({ name: "overview" });
}

async function withPasskey(): Promise<void> {
  busy.value = "passkey";
  passkeyError.value = undefined;
  passwordError.value = undefined;
  try {
    // At the simple level, the same gesture opens the keys, which this browser then remembers (docs/adr/0054).
    await signInWithPasskey();
    await enter();
  } catch (failure) {
    passkeyError.value = errorCode(failure);
  } finally {
    busy.value = undefined;
  }
}

/** Shows the page of the code, and waits for one; `refusal`: why the one before did not do. */
async function askCode(refusal?: ErrorCode): Promise<string> {
  codeRefusal.value = refusal;
  page.value = "code";
  busy.value = undefined;
  const typed = new Promise<string>((resolve, reject) => {
    waiting = {
      give: resolve,
      giveUp: () => {
        reject(new GivenUp());
      },
    };
  });
  await nextTick();
  codeField.value?.clear();
  codeField.value?.focus();
  return typed;
}

async function withPassword(): Promise<void> {
  busy.value = "password";
  passkeyError.value = undefined;
  passwordError.value = undefined;
  try {
    await signInWithPassword(name.value, passwordField.value?.read() ?? "", askCode);
    passwordField.value?.clear();
    await enter();
  } catch (failure) {
    page.value = "ways";
    if (failure instanceof GivenUp) {
      passwordField.value?.clear();
      return;
    }
    passwordError.value = errorCode(failure);
    await nextTick();
    if (failure instanceof ApiFailure && failure.code === "password_refused") passwordField.value?.focus();
  } finally {
    waiting = undefined;
    busy.value = undefined;
  }
}

function sendCode(): void {
  busy.value = "code";
  codeRefusal.value = undefined;
  waiting?.give((codeField.value?.read() ?? "").replace(/\s/gu, ""));
}
</script>

<template>
  <section v-show="page === 'ways'" class="sign-in" aria-labelledby="sign-in-title">
    <h1 id="sign-in-title">{{ t("signIn.title") }}</h1>
    <UiBanner v-if="state.sessionEnded" tone="info" announce data-testid="session-ended">
      {{ t("errors.session_ended") }}
    </UiBanner>
    <div class="stack-sm">
      <UiButton
        variant="primary"
        icon="key"
        class="sign-in__wide"
        :loading="busy === 'passkey'"
        :disabled="busy !== undefined"
        @click="withPasskey"
      >
        {{ t("signIn.passkey") }}
      </UiButton>
      <ErrorMessage :code="passkeyError" />
      <p v-if="passkeyError === 'passkey_cancelled'" class="small muted">{{ t("signIn.passkeyElsewhere") }}</p>
    </div>
    <p class="sign-in__or">{{ t("signIn.or") }}</p>
    <form class="form" data-testid="password-sign-in" @submit.prevent="withPassword">
      <UiTextField v-model="name" :label="t('signIn.name')" autocomplete="username" maxlength="64" required />
      <UiSecretField
        ref="passwordField"
        :label="t('signIn.password')"
        :hint="t('signIn.passwordHint')"
        autocomplete="current-password"
        required
      />
      <p v-if="busy === 'password'" class="small muted" role="status">{{ t("signIn.checking") }}</p>
      <div v-if="passwordError" class="stack-sm">
        <ErrorMessage :code="passwordError" />
        <p v-if="passwordError === 'sign_in_held'" class="small muted">{{ t("signIn.otherWays") }}</p>
      </div>
      <UiButton type="submit" class="sign-in__wide" :loading="busy === 'password'" :disabled="busy !== undefined">
        {{ t("signIn.submit") }}
      </UiButton>
    </form>
    <RouterLink :to="{ name: 'lost' }" class="sign-in__lost">{{ t("signIn.lost") }}</RouterLink>
  </section>
  <section v-if="page === 'code'" class="sign-in" aria-labelledby="sign-in-code-title">
    <div class="stack-sm">
      <h1 id="sign-in-code-title">{{ t("signIn.codeTitle") }}</h1>
      <p class="lead">{{ t("signIn.codeLead") }}</p>
    </div>
    <form class="form" data-testid="totp-sign-in" @submit.prevent="sendCode">
      <UiTextField
        ref="codeField"
        :label="t('signIn.code')"
        :hint="t('signIn.codeHint')"
        :error="codeError"
        name="one-time-code"
        autocomplete="one-time-code"
        inputmode="numeric"
        maxlength="7"
        mono
        required
      />
      <UiButton type="submit" variant="primary" class="sign-in__wide" :loading="busy === 'code'">
        {{ t("signIn.submit") }}
      </UiButton>
    </form>
    <div class="actions">
      <RouterLink :to="{ name: 'recover' }">{{ t("signIn.phoneLost") }}</RouterLink>
      <UiButton variant="ghost" size="sm" @click="waiting?.giveUp()">{{ t("signIn.otherWay") }}</UiButton>
    </div>
  </section>
</template>

<style scoped>
.sign-in {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.sign-in__wide {
  width: 100%;
  justify-content: center;
}

.sign-in__or {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--muted);
  font-size: 13px;
}

.sign-in__or::before,
.sign-in__or::after {
  flex: 1;
  height: 1px;
  background: var(--line);
  content: "";
}

.sign-in__lost {
  align-self: flex-start;
}

@media (width <= 760px) {
  .sign-in__wide {
    min-height: 48px;
    font-size: 15px;
  }

  /* Easy to touch, at the end of the page. */
  .sign-in__lost {
    padding: 10px 0;
  }
}
</style>
