<script setup lang="ts">
// Adding a way in, or changing how one signs in (docs/adr/0057): the person confirms, makes the new way, and only then
// may the former one go, once the new one alone has answered. What the choice does to the protection is said before,
// beside it. An account has one password at most: with one, only a passkey is left to add.
import { computed, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { type AccountDetails, api, type ErrorCode, type NewTotp, type WaysIn } from "../api.js";
import { isCodeError } from "../components/code-error.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import type { NewPasswordFieldsApi, TotpSetupApi } from "../components/exposed.js";
import NewPasswordFields from "../components/NewPasswordFields.vue";
import { type SecurityNotice, waysWith } from "../components/security/notice.js";
import SecurityPage from "../components/security/SecurityPage.vue";
import CompareWays from "../components/visit/CompareWays.vue";
import TotpSetup from "../components/visit/TotpSetup.vue";
import { weakestOf, type WayIn, wayOptions, WAYS } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiLevel, UiRadioGroup, UiSkeleton } from "../kit/index.js";
import { addPasskey, type PasswordChange, removePasskey, removePassword, startPassword } from "../keys/flows.js";
import type { OnlyWay } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const account = ref<AccountDetails>();
const way = ref<WayIn>("passkey");
const former = ref<"keep" | "replace">("keep");
const page = ref<"choice" | "password" | "totp">("choice");
const busy = ref(false);
const error = ref<ErrorCode>();
const passwordFields = useTemplateRef<NewPasswordFieldsApi>("newPassword");
const totpSetup = useTemplateRef<TotpSetupApi>("totpSetup");
const totp = shallowRef<NewTotp>();
let change: PasswordChange | undefined;
let password: string | undefined;

onMounted(async () => {
  try {
    account.value = await api.account();
  } catch (failure) {
    error.value = errorCode(failure);
  }
});

const options = computed(() =>
  wayOptions(t, account.value?.waysIn.password === true ? ["passkey"] : undefined, {
    passkey: { name: "security.adding.passkey", text: "security.adding.passkeyText" },
    totp: { text: "security.adding.totpText" },
    password: { text: "security.adding.passwordText" },
  }),
);
/** Only an account with one way in is asked what becomes of it: with more, each is removed from their list. */
const single = computed(
  () => account.value !== undefined && account.value.waysIn.passkeys + Number(account.value.waysIn.password) === 1,
);
const replacing = computed(() => single.value && former.value === "replace");
const formerOptions = computed(() => [
  {
    value: "keep" as const,
    label: t("security.adding.keep"),
    hint: t("security.adding.keepText"),
    note: t("visit.account.advised"),
  },
  { value: "replace" as const, label: t("security.adding.replace"), hint: t("security.adding.replaceText") },
]);

const CHOOSE = {
  passkey: "security.adding.createPasskey",
  totp: "security.adding.choosePassword",
  password: "security.adding.choosePassword",
} as const;
const SAVE = {
  passkey: "security.adding.save",
  totp: "visit.account.setUpTotp",
  password: "security.adding.save",
} as const;

const today = computed<WayIn>(
  () => (account.value === undefined ? undefined : weakestOf(account.value.waysIn)) ?? "passkey",
);
const after = computed<WayIn>(() => {
  const ways: WaysIn =
    replacing.value || account.value === undefined
      ? { passkeys: 0, password: false, totp: false }
      : account.value.waysIn;
  return (
    weakestOf(
      way.value === "passkey"
        ? { ...ways, passkeys: ways.passkeys + 1 }
        : { ...ways, password: true, totp: way.value === "totp" },
    ) ?? "passkey"
  );
});
const words = computed(() => {
  const difference = WAYS[after.value].level - WAYS[today.value].level;
  if (difference === 0) return t("security.adding.same");
  if (difference > 0) return t("security.adding.better");
  const risk = after.value === "totp" ? t("security.adding.totpRisk") : t("security.adding.passwordRisk");
  return replacing.value ? risk : `${t("security.adding.weakest")} ${risk}`;
});
const steps = computed(() => [
  { title: t("security.adding.confirm"), text: t("security.adding.confirmText") },
  { title: t("security.adding.create"), text: t("security.adding.createText") },
  { title: t("security.adding.former"), text: t("security.adding.formerText") },
]);
const head = computed(() => {
  switch (page.value) {
    case "choice":
      return { title: t("security.adding.title"), lead: t("security.adding.lead") };
    case "password":
      return { title: t("security.adding.passwordTitle"), lead: t("security.adding.passwordLead") };
    case "totp":
      return { title: t("visit.totp.title"), lead: t("visit.totp.lead") };
  }
});

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
    // The code waited too long: the password starts again, with a new secret.
    if (error.value === "ceremony_expired" && page.value === "totp") page.value = "password";
  } finally {
    busy.value = false;
  }
}

/** The new way in is added: the former one goes if the person asked, once the new one alone has answered. */
async function finish(tried: OnlyWay, opensKeys: boolean): Promise<void> {
  password = undefined;
  change = undefined;
  let notice: SecurityNotice = opensKeys ? "added" : "signsInOnly";
  await refresh();
  if (replacing.value && opensKeys) {
    const passkey = account.value?.passkeys[0];
    try {
      await (passkey === undefined ? removePassword(tried) : removePasskey(passkey.id, tried));
      notice = "replaced";
    } catch {
      // The new way in is there all the same: the former one stays, and its list removes it.
      notice = "notReplaced";
    }
    await refresh();
  }
  await router.push(waysWith(notice));
}

function choose(): Promise<void> {
  return run(async () => {
    if (way.value === "passkey") {
      const { id, opensKeys } = await addPasskey();
      await finish({ passkey: id }, opensKeys);
      return;
    }
    change = await startPassword("passwordAdded");
    page.value = "password";
  });
}

async function savePassword(): Promise<void> {
  const chosen = passwordFields.value?.take({ name: state.session?.account.name ?? "", host: location.hostname });
  if (chosen === undefined) return;
  await run(async () => {
    if (way.value === "totp") {
      totp.value = await api.passwordTotp();
      password = chosen;
      page.value = "totp";
      return;
    }
    await change?.save(chosen);
    await finish("password", true);
  });
}

function saveCode(): Promise<void> {
  return run(async () => {
    if (password === undefined) return;
    await change?.save(password, totpSetup.value?.read() ?? "");
    await finish("password", true);
  });
}
</script>

<template>
  <SecurityPage v-bind="head" below-ways>
    <template v-if="account">
      <template v-if="page === 'choice'">
        <ol class="steps">
          <li v-for="(step, index) in steps" :key="step.title" class="steps__step">
            <span class="steps__number" aria-hidden="true">{{ index + 1 }}</span>
            <span class="steps__words">
              <strong>{{ step.title }}</strong>
              <span class="muted">{{ step.text }}</span>
            </span>
          </li>
        </ol>
        <form class="form choice" data-testid="add-a-way" @submit.prevent="choose">
          <div class="stack-sm">
            <UiRadioGroup v-model="way" :label="t('security.adding.question')" :options="options" variant="cards" />
            <p v-if="account.waysIn.password" class="small muted">{{ t("security.adding.onePassword") }}</p>
            <div v-else><CompareWays /></div>
          </div>
          <UiRadioGroup
            v-if="single"
            v-model="former"
            :label="t('security.adding.current')"
            :options="formerOptions"
            variant="cards"
          />
          <ErrorMessage :code="error" />
          <div class="actions">
            <UiButton type="submit" variant="primary" :icon="way === 'passkey' ? 'key' : undefined" :loading="busy">
              {{ t(CHOOSE[way]) }}
            </UiButton>
            <UiButton variant="ghost" :disabled="busy" :to="{ name: 'security-ways' }">{{ t("kit.cancel") }}</UiButton>
          </div>
        </form>
      </template>
      <form v-show="page === 'password'" class="form" data-testid="new-password" @submit.prevent="savePassword">
        <NewPasswordFields
          ref="newPassword"
          :label="t('visit.account.passwordLabel')"
          :hint="t('visit.account.passwordHint')"
          :again="t('visit.account.again')"
        />
        <ErrorMessage :code="error" />
        <div class="actions">
          <UiButton type="submit" variant="primary" :loading="busy">
            {{ t(SAVE[way]) }}
          </UiButton>
          <UiButton variant="ghost" :disabled="busy" @click="page = 'choice'">{{ t("visit.back") }}</UiButton>
        </div>
      </form>
      <form v-if="page === 'totp' && totp" class="form" data-testid="new-totp" @submit.prevent="saveCode">
        <TotpSetup ref="totpSetup" :totp="totp" :error="error" />
        <ErrorMessage :code="isCodeError(error) ? undefined : error" />
        <div class="actions">
          <UiButton type="submit" variant="primary" :loading="busy">{{ t("security.adding.save") }}</UiButton>
          <UiButton variant="ghost" :disabled="busy" @click="page = 'password'">{{ t("visit.back") }}</UiButton>
        </div>
      </form>
    </template>
    <ErrorMessage v-else-if="error" :code="error" />
    <UiSkeleton v-else :lines="6" />
    <template v-if="account" #aside>
      <section class="stack" :aria-label="t('security.adding.protection')" data-testid="protection-change">
        <h2 class="protection__title">{{ t("security.adding.protection") }}</h2>
        <UiLevel :label="t('security.adding.today')" :word="t(WAYS[today].strength)" :level="WAYS[today].level" />
        <div aria-live="polite" class="stack">
          <UiLevel :label="t('security.adding.after')" :word="t(WAYS[after].strength)" :level="WAYS[after].level" />
          <p class="small muted">{{ words }}</p>
        </div>
      </section>
    </template>
  </SecurityPage>
</template>

<style scoped>
.choice {
  gap: 24px;
}

.steps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.steps__step {
  display: flex;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  font-size: 13px;
  line-height: 20px;
}

.steps__number {
  display: grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  font-size: 11px;
}

.steps__words {
  display: flex;
  flex-direction: column;
}

.protection__title {
  font-size: 13px;
  line-height: 20px;
}
</style>
