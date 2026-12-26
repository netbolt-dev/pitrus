<script setup lang="ts">
// The password of the backups (docs/adr/0057), asked for when the passkey just made signs in without being able to
// decrypt: some places that keep passkeys only know how to sign in. What the passkey does and what is missing are drawn
// first; another passkey, made elsewhere, does without this password. It never signs in, unless its owner says so later.
// The first visit asks for it, and so does getting back in (`journey`), each with its own way to make another passkey.
import { computed, ref, useTemplateRef } from "vue";

import type { ErrorCode } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type JourneyStep, UiBanner, UiButton } from "../../kit/index.js";
import { protectWithAnotherPasskey } from "../../keys/flows.js";
import { errorCode } from "../../passkeys.js";
import { state } from "../../session.js";
import ErrorMessage from "../ErrorMessage.vue";
import type { NewPasswordFieldsApi } from "../exposed.js";
import NewPasswordFields from "../NewPasswordFields.vue";
import PairsDiagram from "./PairsDiagram.vue";
import VisitPage from "./VisitPage.vue";

const props = defineProps<{
  guest: boolean;
  protect: (password: string) => Promise<void>;
  /** Makes a passkey elsewhere, and says whether that one can decrypt. */
  another?: () => Promise<boolean>;
  journey?: { readonly label: string; readonly steps: JourneyStep[]; readonly current: number };
}>();
const emit = defineEmits<{ done: [] }>();
const { t } = useTexts();
const fields = useTemplateRef<NewPasswordFieldsApi>("fields");
const busy = ref<"password" | "passkey">();
const error = ref<ErrorCode>();
const refusedAgain = ref(false);
const hint = computed(() => {
  if (props.journey !== undefined) return t("recover.way.passwordHint");
  return props.guest ? t("visit.backupPassword.hintGuest") : t("visit.backupPassword.hint");
});

const pairs = computed(() => [
  {
    from: {
      title: t("visit.backupPassword.passkey"),
      text: t("visit.backupPassword.created"),
      icon: "key" as const,
      look: "done" as const,
    },
    to: { title: t("visit.backupPassword.passkeyText") },
  },
  {
    from: {
      title: t("visit.backupPassword.password"),
      text: t("visit.backupPassword.toChoose"),
      icon: "lock" as const,
      look: "here" as const,
    },
    to: { title: t("visit.backupPassword.passwordText") },
  },
]);
const facts = computed(() => [
  { title: t("visit.whyScreen"), text: t("visit.backupPassword.whyText") },
  { title: t("visit.backupPassword.from"), text: t("visit.backupPassword.fromText") },
  { title: t("visit.when"), text: t("visit.backupPassword.whenText") },
  { title: t("visit.whyMandatory"), text: t("visit.backupPassword.mandatoryText") },
]);

async function run(what: "password" | "passkey", action: () => Promise<boolean>): Promise<void> {
  busy.value = what;
  error.value = undefined;
  try {
    if (await action()) emit("done");
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = undefined;
  }
}

async function submit(): Promise<void> {
  const password = fields.value?.take({ name: state.session?.account.name ?? "", host: location.hostname });
  if (password === undefined) return;
  await run("password", async () => {
    await props.protect(password);
    fields.value?.clear();
    return true;
  });
}

function elsewhere(): Promise<void> {
  refusedAgain.value = false;
  return run("passkey", async () => {
    const opens = await (props.another ?? protectWithAnotherPasskey)();
    refusedAgain.value = !opens;
    return opens;
  });
}
</script>

<template>
  <VisitPage
    :current="journey?.current ?? 1"
    kind="mandatory"
    :guest="guest"
    :journey="journey"
    :title="t('visit.backupPassword.title')"
    :lead="t('visit.backupPassword.lead')"
    :facts="facts"
  >
    <PairsDiagram :pairs="pairs" />
    <form class="form" data-testid="backup-password" @submit.prevent="submit">
      <NewPasswordFields
        ref="fields"
        :label="t('visit.backupPassword.label')"
        :hint="hint"
        :again="t('visit.account.again')"
      />
      <UiBanner v-if="refusedAgain" tone="info" announce>{{ t("visit.backupPassword.elsewhereRefused") }}</UiBanner>
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy === 'password'" :disabled="busy !== undefined">
          {{ t("visit.continue") }}
        </UiButton>
      </div>
    </form>
    <div class="elsewhere">
      <h2 class="elsewhere__title">{{ t("visit.backupPassword.elsewhereLead") }}</h2>
      <p class="muted">{{ t("visit.backupPassword.elsewhereText") }}</p>
      <div class="actions">
        <UiButton icon="key" :loading="busy === 'passkey'" :disabled="busy !== undefined" @click="elsewhere">
          {{ t("visit.backupPassword.elsewhere") }}
        </UiButton>
      </div>
    </div>
  </VisitPage>
</template>

<style scoped>
.elsewhere {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 20px;
  border-top: 1px solid var(--line);
}

.elsewhere__title {
  font-size: 15px;
}
</style>
