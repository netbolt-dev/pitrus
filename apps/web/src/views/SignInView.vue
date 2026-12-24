<script setup lang="ts">
// Sign-in: a passkey, or, behind a row few people open, a recovery code. A phone says the same things in its own
// words, as the canvas draws them.
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

import { api, type ErrorCode } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { useTexts } from "../i18n/index.js";
import { UiBanner, UiButton, UiDisclosure, UiTextField, useNarrow } from "../kit/index.js";
import { signInWithPasskey as signIn } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const phone = useNarrow();
const busy = ref(false);
const passkeyError = ref<ErrorCode>();
const recoveryError = ref<ErrorCode>();
const recoveryCode = ref("");
const recoveryOpen = ref(false);

/** A refused code is said under its field; any other failure under the button. */
const codeRefused = computed(() => recoveryError.value === "invalid_recovery_code");
const codeError = computed(() =>
  codeRefused.value ? (phone.value ? t("signIn.codeRefusedPhone") : t("errors.invalid_recovery_code")) : undefined,
);

async function signedIn(): Promise<void> {
  await refresh();
  await router.push({ name: "overview" });
}

async function signInWithPasskey(): Promise<void> {
  busy.value = true;
  passkeyError.value = undefined;
  try {
    // At the simple level, the same gesture opens the keys, which this browser then remembers (docs/adr/0054).
    await signIn();
    await signedIn();
  } catch (failure) {
    passkeyError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

async function signInWithRecoveryCode(): Promise<void> {
  busy.value = true;
  recoveryError.value = undefined;
  try {
    await api.signInWithRecoveryCode(recoveryCode.value);
    recoveryCode.value = "";
    await signedIn();
  } catch (failure) {
    recoveryError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

function closeRecovery(): void {
  recoveryOpen.value = false;
  recoveryError.value = undefined;
}
/** On a phone, the row that opens the recovery form says only its lead: the form says the rest. */
const recoveryLabel = computed(() => (phone.value ? "" : t("signIn.recoveryOpen")));
</script>

<template>
  <section class="sign-in" aria-labelledby="sign-in-title">
    <div class="stack-sm">
      <h1 id="sign-in-title">{{ t("signIn.title") }}</h1>
      <p class="lead">{{ phone ? t("signIn.introPhone") : t("signIn.intro") }}</p>
    </div>
    <UiBanner v-if="state.sessionEnded" tone="info" announce data-testid="session-ended">
      {{ t("errors.session_ended") }}
    </UiBanner>
    <div class="sign-in__passkey">
      <UiButton variant="primary" icon="key" :loading="busy" class="sign-in__wide" @click="signInWithPasskey">
        {{ t("signIn.passkey") }}
      </UiButton>
      <ErrorMessage :code="passkeyError" />
      <p v-if="phone" class="sign-in__hint">{{ t("signIn.passkeyHintPhone") }}</p>
    </div>
    <UiDisclosure
      v-model:open="recoveryOpen"
      variant="reveal"
      :lead="t('signIn.recoveryLead')"
      :label="recoveryLabel"
      class="sign-in__recovery"
    >
      <form class="form" @submit.prevent="signInWithRecoveryCode">
        <div class="stack-sm">
          <h2>{{ phone ? t("signIn.recoveryTitlePhone") : t("signIn.recoveryTitle") }}</h2>
          <p class="muted">{{ phone ? t("signIn.recoveryIntroPhone") : t("signIn.recoveryIntro") }}</p>
        </div>
        <UiTextField
          v-model="recoveryCode"
          :label="t('signIn.recoveryLabel')"
          :error="codeError"
          mono
          autocomplete="off"
          maxlength="64"
          required
        />
        <ErrorMessage v-if="!codeRefused" :code="recoveryError" />
        <UiButton type="submit" :disabled="busy" class="sign-in__wide">{{ t("signIn.recoverySubmit") }}</UiButton>
        <UiButton v-if="phone" variant="ghost" class="sign-in__wide" @click="closeRecovery">
          {{ t("signIn.recoveryCancel") }}
        </UiButton>
      </form>
    </UiDisclosure>
  </section>
</template>

<style scoped>
.sign-in {
  display: flex;
  flex-direction: column;
  gap: 32px;
}

.sign-in__passkey {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sign-in__wide {
  width: 100%;
  justify-content: center;
}

.sign-in__hint {
  color: var(--subtle);
  font-size: 12px;
  text-align: center;
}

.sign-in__recovery {
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.sign-in__recovery h2 {
  font-size: 15px;
}

@media (width <= 760px) {
  /* On a phone, the way out sits at the foot of the screen, as the canvas draws it. */
  .sign-in {
    gap: 24px;
    min-height: calc(100dvh - 150px);
  }

  .sign-in__recovery {
    margin-top: auto;
    border-top: 0;
  }

  .sign-in__wide {
    min-height: 48px;
    font-size: 15px;
  }

  .sign-in__recovery :deep(.ui-disclosure__row) {
    justify-content: center;
    font-weight: 500;
  }

  .sign-in__recovery :deep(.ui-disclosure__row-chevron) {
    display: none;
  }
}
</style>
