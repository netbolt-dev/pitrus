<script setup lang="ts">
// Getting back in, last page (docs/adr/0057): what came back with the file, and what is left to do, each with how much
// it matters. The key of the platform is not in the file; a former passkey may be on the lost device: the new way in
// answers before one is removed.
import { computed, onMounted, ref } from "vue";

import {
  type AccountDetails,
  api,
  type ErrorCode,
  type KeysOverview,
  type PasskeyInfo,
  type Settings,
} from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { useRecoverJourney } from "../components/recover-journey.js";
import RescueFileDialog from "../components/RescueFileDialog.vue";
import StepKind from "../components/visit/StepKind.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { passkeyName, weakestOf } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import { UiButton, UiSkeleton } from "../kit/index.js";
import { backupsClosedTo } from "../keys/closed.js";
import { removePasskey } from "../keys/flows.js";
import { recoveredPasskey } from "../keys/recovery.js";
import { errorCode } from "../passkeys.js";
import { platformName, state } from "../session.js";

const { t, date } = useTexts();
const journey = useRecoverJourney();
const account = ref<AccountDetails>();
const keys = ref<KeysOverview>();
const settings = ref<Settings>();
const busy = ref(false);
const error = ref<ErrorCode>();
const makingFile = ref(false);
const fileMade = ref(false);

const own = computed(() => keys.value?.administrators.find(({ id }) => id === state.session?.account.id));
const backupsOpen = computed(() => keys.value === undefined || !backupsClosedTo(keys.value, state.session?.account.id));
const platformKeyMissing = computed(
  () => settings.value?.platformAccess?.mode === "sealed" && own.value?.platformKey !== true,
);
/** The passkey made in this recovery; after a reload of the page, the last one made, for an account with no password. */
const newPasskey = computed(() => {
  const made = recoveredPasskey();
  if (made !== undefined || account.value === undefined || account.value.waysIn.password) return made;
  return [...account.value.passkeys].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.id;
});
const former = computed(() => account.value?.passkeys.filter(({ id }) => id !== newPasskey.value) ?? []);
const SIGN_IN = {
  passkey: "recover.done.signInPasskey",
  totp: "recover.done.signInTotp",
  password: "recover.done.signInPassword",
} as const;
const facts = computed(() => {
  if (account.value === undefined || keys.value === undefined) return [];
  const way = newPasskey.value === undefined ? (weakestOf(account.value.waysIn) ?? "passkey") : "passkey";
  return [
    { title: t("recover.done.signIn"), text: t(SIGN_IN[way]) },
    ...(backupsOpen.value ? [{ title: t("recover.done.backups"), text: t("recover.done.backupsText") }] : []),
    {
      title: t("recover.done.agents"),
      text: backupsOpen.value ? t("recover.done.agentsBackText") : t("recover.done.agentsText"),
    },
  ];
});

async function load(): Promise<void> {
  try {
    [account.value, keys.value, settings.value] = await Promise.all([api.account(), api.keys(), api.settings()]);
  } catch (failure) {
    error.value = errorCode(failure);
  }
}
onMounted(load);

async function remove(passkey: PasskeyInfo): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    await removePasskey(passkey.id, newPasskey.value === undefined ? "password" : { passkey: newPasskey.value });
    await load();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <VisitPage
    :current="4"
    :journey="journey"
    :title="t('recover.done.title')"
    :lead="backupsOpen ? t('recover.done.lead') : t('recover.done.leadClosed')"
    :facts="facts"
    :aside="t('recover.done.back')"
  >
    <div v-if="account && keys">
      <h2 class="next__title">{{ t("recover.done.left") }}</h2>
      <ErrorMessage :code="error" />
      <ul class="next" data-testid="left-to-do">
        <li v-if="!backupsOpen" class="next__item">
          <div class="next__words">
            <h3 class="next__name">{{ t("recover.done.openBackups") }} <StepKind /></h3>
            <p class="muted">{{ t("recover.done.openBackupsText") }}</p>
          </div>
          <UiButton size="sm" :to="{ name: 'security' }">{{ t("recover.done.openBackupsAction") }}</UiButton>
        </li>
        <li v-if="platformKeyMissing" class="next__item" data-testid="platform-key-left">
          <div class="next__words">
            <h3 class="next__name">{{ t("recover.done.platformKey", { platform: platformName }) }} <StepKind /></h3>
            <p class="muted">{{ t("recover.done.platformKeyText") }}</p>
          </div>
          <UiButton size="sm" :to="{ name: 'settings', hash: '#access' }">
            {{ t("recover.done.platformKeyAction", { platform: platformName }) }}
          </UiButton>
        </li>
        <li v-for="passkey in former" :key="passkey.id" class="next__item" data-testid="former-way">
          <div class="next__words">
            <h3 class="next__name">
              {{ t("recover.done.former", { way: passkeyName(t, passkey) }) }} <StepKind advised />
            </h3>
            <p class="muted">{{ t("recover.done.formerText", { date: date(passkey.createdAt) }) }}</p>
          </div>
          <UiButton size="sm" :disabled="busy" @click="remove(passkey)">{{ t("recover.done.remove") }}</UiButton>
        </li>
        <li v-if="!fileMade" class="next__item">
          <div class="next__words">
            <h3 class="next__name">{{ t("recover.done.newFile") }} <StepKind optional /></h3>
            <p class="muted">{{ t("recover.done.newFileText") }}</p>
          </div>
          <UiButton size="sm" :disabled="busy" @click="makingFile = true">{{ t("recover.done.create") }}</UiButton>
        </li>
      </ul>
      <RescueFileDialog v-model:open="makingFile" :keys="keys" @made="fileMade = true" />
    </div>
    <UiSkeleton v-else-if="!error" :lines="6" />
    <ErrorMessage v-else :code="error" />
    <div class="actions">
      <UiButton variant="primary" :to="{ name: 'overview' }">{{ t("recover.done.enter") }}</UiButton>
    </div>
  </VisitPage>
</template>

<style scoped>
.next {
  margin: 0;
  padding: 0;
  list-style: none;
}

.next__title {
  font-size: 18px;
  line-height: 26px;
}

.next__item {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px 16px;
  padding: 16px 0;
  border-bottom: 1px solid var(--line);
}

.next__words {
  display: flex;
  flex: 1 1 280px;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.next__name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-size: 15px;
  line-height: 24px;
}
</style>
