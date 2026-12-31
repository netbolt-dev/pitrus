<script setup lang="ts">
// Protecting a database (docs/adr/0027): what Pitrus checks first, shown with its remedy; then the agent of its
// server, installed first if there is none, its key made in this browser and certified with the master key; then the
// engine version, prefilled from the image's tag and checked by the first job. One button does it all: its dialog says
// what happens to the database, the restart included, then the agent is installed and the protection follows without
// another question (docs/adr/0054). A restore that would not be possible is a warning the person agrees to, never a
// refusal. In manual mode, Pitrus does not read the platform: the person first enters what its screens show of the
// database, installs the agent by hand, then gives the main password when they protect it, held for the session only.
// When no agent is known on the server but one installed earlier may run on it under another name, the
// person says which server it is first: Pitrus never installs a second agent unasked, and never leaves them stuck.
// The page is three numbered steps, the database, the agent of its server, then the protection, each done, under way or
// to come; the button that protects stays in sight, with why it cannot be pressed yet. A database the agent could not
// reach, or whose main password the platform does not give, stops everything from the first step: no agent is
// installed for a database that could not be protected (section 3.2). On a phone, protecting is done on a computer
// (docs/adr/0053).
import { computed, onMounted, reactive, ref, useTemplateRef } from "vue";
import { useRoute, useRouter } from "vue-router";

import {
  type AgentSummary,
  api,
  type DatabaseCheck,
  type ErrorCode,
  type ManualDetails,
  type ProcedureView,
} from "../api.js";
import type { MessageKey } from "../i18n/messages.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import ErasureDelay from "../components/ErasureDelay.vue";
import type { MasterKeyInputApi } from "../components/exposed.js";
import MasterKeyInput from "../components/MasterKeyInput.vue";
import { daysText } from "../components/retention.js";
import { useTexts } from "../i18n/index.js";
import {
  type FieldApi,
  type SectionStepState,
  UiBanner,
  UiBulletList,
  UiButton,
  UiCheckbox,
  UiCombobox,
  UiDialog,
  UiDisclosure,
  UiEmptyState,
  UiIcon,
  UiNumberField,
  UiPageHeader,
  UiProperties,
  UiProperty,
  UiRadioGroup,
  UiRelativeTime,
  UiSecretField,
  UiSection,
  UiSelect,
  UiSkeleton,
  UiStatus,
  UiTextField,
  type RadioOption,
  useNarrow,
} from "../kit/index.js";
import { installAgent } from "../keys/flows.js";
import { withKeys } from "../keys/handover.js";
import { lightConfirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { manualDraft } from "../procedures/manual-draft.js";
import { startOnArrival } from "../procedures/planned.js";
import { planProtection } from "../procedures/protect.js";
import { useTrail } from "../trail.js";

const { t, server } = useTexts();
const narrow = useNarrow();
const route = useRoute();
const router = useRouter();
/**
 * The database, and whether it is entered by hand: read once, as the page opens. Left while it still loads, the page
 * finishes what it began, and the route is then that of another page.
 */
const ref_ = String(route.params.ref);
const manual = route.name === "protect-manual";
const check = ref<DatabaseCheck>();
const masterKept = ref(true);
const installation = ref<ProcedureView>();
const loaded = ref(false);
const error = ref<ErrorCode>();
const version = ref("");
const riskAccepted = ref(false);
/** Its own kept duration, or none for the general one: it starts from the last one it had (docs/adr/0063). */
const keepDays = ref<number>();
const busy = ref(false);
const heartbeat = useTemplateRef<FieldApi>("heartbeat");
const masterKey = useTemplateRef<MasterKeyInputApi>("masterKey");
const mainPassword = useTemplateRef<FieldApi>("mainPassword");
/** The platform Pitrus drives: its name, and in manual mode its own words for where it shows a server's name. */
const platform = ref<string>();
const platformName = computed(() => platform.value ?? "");
/** The agent of the database's server, once installed: its name and since when. */
const agent = ref<AgentSummary>();
/**
 * The dialog open: the protection's, which says what it does to the database, or in manual mode the installation's,
 * which only asks for the master key when Pitrus does not keep it.
 */
const confirming = ref<"protect" | "install">();
/** The fields of the manual form left empty when the person checked it. */
const missing = ref(new Set<string>());
/** Where each platform shows a server's name, in its own words (docs/adr/0027). */
const SERVER_WHERE: Record<string, MessageKey> = { dokploy: "platform.dokploy.serverWhere" };
/** Where each platform shows a database's identifier, in its own words. */
const REF_WHERE: Record<string, MessageKey> = { dokploy: "platform.dokploy.refWhere" };
const serverHint = computed(() => t("manual.serverHint"));
const refHint = computed(() => t("manual.refHint"));
/** Where the platform shows a value, in its own words, behind a disclosure; undefined for a platform without them. */
const serverWhere = computed(() => where(SERVER_WHERE));
const refWhere = computed(() => where(REF_WHERE));
function where(words: Record<string, MessageKey>): string | undefined {
  const key = words[platform.value?.toLowerCase() ?? ""];
  return key === undefined ? undefined : t(key);
}
/** The person's answer to the question of the server: an agent's identifier, or another server. */
const OTHER_SERVER = "other";
const serverAnswer = ref<string>("");
/** The person said the server is none of those the question named: a new agent may go on it. */
const otherServer = ref(false);
const serverOptions = computed<RadioOption<string>[]>(() => [
  ...(check.value?.serverQuestion ?? []).map((agent) => ({
    value: agent.id,
    label: t("protect.serverIsAgentOf", { name: server(agent.serverName) }),
  })),
  { value: OTHER_SERVER, label: t("protect.serverOther") },
]);
/** The question is asked until the person answers it. */
const asking = computed(() => check.value?.serverQuestion !== null && check.value !== undefined && !otherServer.value);
/** The form of manual mode, as typed: read into {@link ManualDetails} when the person checks the database. */
const form = reactive({
  ref: "",
  name: "",
  image: "",
  server: "",
  placeRef: "",
  host: "",
  port: "5432",
  mainUser: "",
  dataPath: "",
  dataVolume: "",
  command: "",
  arguments: "",
  onNetwork: true,
});

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function detailsOfForm(): ManualDetails {
  const command = lines(form.command);
  return {
    ref: form.ref.trim(),
    name: form.name.trim(),
    image: form.image.trim(),
    server: form.server.trim(),
    placeRef: form.placeRef.trim() === "" ? null : form.placeRef.trim(),
    host: form.host.trim(),
    port: Number(form.port),
    mainUser: form.mainUser.trim(),
    dataPath: form.dataPath.trim(),
    dataVolumes: form.dataVolume.trim() === "" ? [] : [form.dataVolume.trim()],
    command: command.length === 0 ? null : command,
    arguments: lines(form.arguments),
    onPlatformNetwork: form.onNetwork,
  };
}

async function checkManual(details: ManualDetails): Promise<void> {
  const checked = await api.checkManual(details);
  manualDraft.value = details;
  check.value = checked;
  version.value = checked.versionHint ?? "";
  keepDays.value = checked.retention.ownKeepDays ?? undefined;
}

/** The fields the check needs: the others may stay empty. */
const REQUIRED = ["name", "ref", "image", "host", "port", "mainUser", "dataPath"] as const;
const missingError = (field: string) => (missing.value.has(field) ? t("manual.toFill") : undefined);

async function submitDetails(): Promise<void> {
  missing.value = new Set(REQUIRED.filter((field) => form[field].trim() === ""));
  if (missing.value.size > 0) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    await checkManual(detailsOfForm());
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

const title = computed(() => t("protect.title", { name: check.value?.name ?? "" }));
/** What a restore waits for, as things stand: another image, or start-up settings Pitrus reads. */
const restoreRiskText = computed(() =>
  check.value?.restoreRisk === "unreadable-image"
    ? t("protect.restoreRiskImage", { engine: check.value.engineName })
    : t("protect.restoreRisk"),
);
useTrail(() => [{ label: manual && check.value === undefined ? t("manual.title") : title.value }]);
const place = computed(() => check.value?.place.join(" / ") ?? "");
const installationId = computed(() => installation.value?.id ?? "");
/** What stops the protection before anything: shown, and the button disabled with it. */
const blocked = computed(() => check.value !== undefined && (check.value.detached || !check.value.mainPasswordKnown));
const installed = computed(() => check.value?.agent?.state === "installed");
const subtitle = computed(() => {
  const checked = check.value;
  if (checked === undefined) return "";
  const engine =
    checked.versionHint === null
      ? checked.engineName
      : t("databases.engineVersion", { engine: checked.engineName, version: checked.versionHint });
  return t("protect.subtitle", { engine, platform: platformName.value });
});
/** No agent on the server yet: outside manual mode, it is installed with the protection. */
const agentMissing = computed(() => check.value?.agent === null && !asking.value && !check.value.serverAmbiguous);
/** Whether the protection can be asked, as far as the agent goes. */
const agentReady = computed(() => installed.value || (agentMissing.value && !manual));
const steps = computed<{ database: SectionStepState; agent: SectionStepState; protect: SectionStepState }>(() => ({
  database: blocked.value ? "current" : "done",
  agent: installed.value && !blocked.value ? "done" : blocked.value || agentReady.value ? "todo" : "current",
  protect: agentReady.value && !blocked.value ? "current" : "todo",
}));
/** Why the button that protects cannot be pressed yet, said next to it. */
const protectReason = computed(() => {
  if (blocked.value) return t("protect.reasonBlocked", { platform: platformName.value });
  if (check.value?.agent?.state === "installing") return t("protect.reasonInstalling");
  if (!agentReady.value) return manual && !asking.value ? t("protect.reasonAgent") : t("protect.reasonServer");
  if (check.value?.restoreRisk !== null && !riskAccepted.value) return t("protect.reasonRisk");
  return undefined;
});

onMounted(async () => {
  try {
    const [keys, list] = await Promise.all([api.keys(), api.procedures()]);
    masterKept.value = keys.masterKey?.kept === true;
    platform.value = (await api.settings().catch(() => undefined))?.platform;
    if (!manual) {
      const checked = await withKeys(() => api.checkDatabase(ref_));
      check.value = checked;
      version.value = checked.versionHint ?? "";
      keepDays.value = checked.retention.ownKeepDays ?? undefined;
    } else if (manualDraft.value !== undefined) {
      await checkManual(manualDraft.value);
    }
    if (check.value?.agent?.state === "installed") {
      const agentId = check.value.agent.id;
      agent.value = (await api.agents().catch(() => ({ agents: [] }))).agents.find(
        (candidate) => candidate.id === agentId,
      );
    }
    installation.value = list.procedures.find(
      (procedure) => procedure.kind === "install-agent" && procedure.agentId === check.value?.agent?.id,
    );
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    loaded.value = true;
  }
});

/** Reads the database's check again, after the registry changed. */
async function checkAgain(): Promise<void> {
  if (manual) {
    if (manualDraft.value !== undefined) await checkManual(manualDraft.value);
  } else {
    check.value = await withKeys(() => api.checkDatabase(ref_));
  }
}

async function answerServer(): Promise<void> {
  const database = check.value;
  if (database === undefined || serverAnswer.value === "") {
    return;
  }
  if (serverAnswer.value === OTHER_SERVER) {
    otherServer.value = true;
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    await api.matchServer(
      serverAnswer.value,
      { server: manual ? null : database.server, serverName: database.serverName ?? "" },
      await lightConfirmation(),
    );
    serverAnswer.value = "";
    await checkAgain();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

/** What the protection takes from the page. */
const asked = computed(() => ({
  name: check.value?.name ?? "",
  ref: check.value?.ref ?? "",
  version: version.value.trim(),
  restoreRiskAccepted: riskAccepted.value,
  keepDays: keepDays.value ?? null,
}));
/** The general kept duration, when a database may be kept for less: null when nothing is deleted, or for a day. */
const generalDays = computed(() => {
  const offered = check.value?.retention;
  return offered === undefined ||
    offered.mode === "keep_everything" ||
    offered.keepDays === null ||
    offered.keepDays < 2
    ? null
    : offered.keepDays;
});
/** The duration that will apply, for its delay: the shorter of the two. */
const keptDays = computed(() =>
  generalDays.value === null ? undefined : Math.min(keepDays.value ?? generalDays.value, generalDays.value),
);
const confirmTitle = computed(() =>
  confirming.value === "install" ? t("protect.masterKeyTitle") : t("protect.title", { name: asked.value.name }),
);
const confirmText = computed(() =>
  confirming.value === "install" ? t("protect.masterKeyHint") : t("protect.confirmIntro"),
);
const confirmLabel = computed(() => (confirming.value === "install" ? t("protect.install") : t("protect.confirm")));
/** What happens to the database, said before anything starts. */
const consequences = computed(() => [
  ...(installed.value ? [] : [{ text: t("protect.confirmAgent") }]),
  { text: t("protect.confirmRestart") },
  { text: t("procedure.noticeConnectionStrings") },
  ...(check.value?.retention.mode === "lifecycle_rules" && keepDays.value !== undefined
    ? [{ text: t("ownRetention.protectRules") }]
    : []),
]);
/** The master key certifies the agent's: asked for in the dialog when Pitrus does not keep it. */
const masterKeyAsked = computed(() => !installed.value && !masterKept.value);

function askProtection(): void {
  error.value = undefined;
  if (version.value.trim() === "") {
    error.value = "invalid_request";
  } else if (manual && (mainPassword.value?.read() ?? "") === "") {
    error.value = "main_password_needed";
  } else {
    confirming.value = "protect";
  }
}

/** In manual mode, the agent is installed on its own, by hand; with the master key kept, nothing is asked first. */
function askInstall(): void {
  if (masterKept.value) {
    void run(install);
  } else {
    error.value = undefined;
    confirming.value = "install";
  }
}

async function run(action: () => Promise<string>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const procedureId = await action();
    confirming.value = undefined;
    await router.push({
      name: "procedure",
      params: { id: procedureId },
      ...(installed.value ? {} : { query: { then: manual ? "manual" : asked.value.ref } }),
    });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

/** Installs the agent, which its page starts at once; outside manual mode, the protection asked follows. */
async function install(): Promise<string> {
  const database = check.value;
  if (database === undefined) throw new Error("No database is checked.");
  const address = heartbeat.value?.read().trim() ?? "";
  const text = masterKept.value ? undefined : await masterKey.value?.read();
  const procedureId = await withKeys(() =>
    installAgent(
      {
        server: database.server,
        // Empty for the platform's own server, which the platform shows without a name.
        serverName: database.serverName ?? "",
        placeRef: database.placeRef,
        heartbeatUrl: address === "" ? null : address,
        otherServer: otherServer.value,
      },
      text,
    ),
  );
  heartbeat.value?.clear();
  masterKey.value?.clear();
  startOnArrival(procedureId, manual ? {} : { next: asked.value });
  return procedureId;
}

/** Protects the database, once its agent is in place. */
async function protect(): Promise<string> {
  const details = manual ? manualDraft.value : undefined;
  const password = mainPassword.value?.read() ?? "";
  const procedureId = await planProtection(
    asked.value,
    details === undefined ? undefined : { details, mainPassword: password },
  );
  mainPassword.value?.clear();
  manualDraft.value = undefined;
  return procedureId;
}

function confirm(): void {
  void run(confirming.value === "protect" && installed.value ? protect : install);
}
</script>

<template>
  <UiPageHeader
    v-if="manual && check === undefined"
    class="page-head"
    :title="t('manual.title')"
    :subtitle="t('manual.introShort', { platform: platformName })"
  />
  <UiPageHeader v-else class="page-head" :title="title" :subtitle="subtitle" />
  <UiSkeleton v-if="!loaded" :lines="4" />
  <UiEmptyState
    v-else-if="narrow"
    icon="info"
    framed
    :title="t('protect.computerTitle')"
    :text="t('protect.computerText')"
  >
    <UiButton :to="{ name: 'databases' }">{{ t("restoreDatabase.back") }}</UiButton>
  </UiEmptyState>
  <form
    v-else-if="manual && check === undefined"
    class="protect-manual"
    data-testid="manual-details"
    novalidate
    @submit.prevent="submitDetails"
  >
    <UiSection
      :title="t('manual.sectionDatabase')"
      :description="t('manual.sectionDatabaseText', { platform: platformName })"
    >
      <div class="protect-manual__grid">
        <UiTextField v-model="form.name" :label="t('manual.name')" :error="missingError('name')" />
        <UiTextField v-model="form.image" :label="t('manual.image')" :error="missingError('image')" mono />
        <div class="protect-manual__wide">
          <UiTextField v-model="form.ref" :label="t('manual.ref')" :hint="refHint" :error="missingError('ref')" mono />
        </div>
      </div>
      <UiDisclosure v-if="refWhere" :label="t('manual.whereOn', { platform: platformName })">
        <p class="small">{{ refWhere }}</p>
      </UiDisclosure>
    </UiSection>
    <UiSection :title="t('manual.sectionWhere')">
      <UiTextField v-model="form.server" :label="t('manual.server')" :hint="serverHint" mono />
      <UiDisclosure v-if="serverWhere" :label="t('manual.whereOn', { platform: platformName })">
        <p class="small">{{ serverWhere }}</p>
      </UiDisclosure>
      <UiTextField
        v-model="form.placeRef"
        :label="t('manual.placeRef')"
        :note="t('manual.optionalPlace')"
        :hint="t('manual.placeRefHint')"
        mono
      />
      <div class="protect-manual__grid protect-manual__grid--port">
        <UiTextField v-model="form.host" :label="t('manual.host')" :error="missingError('host')" mono />
        <UiTextField
          v-model="form.port"
          :label="t('manual.port')"
          :error="missingError('port')"
          inputmode="numeric"
          mono
        />
      </div>
    </UiSection>
    <UiSection :title="t('manual.sectionAccess')" :description="t('manual.sectionAccessText')">
      <div class="protect-manual__grid">
        <UiTextField v-model="form.mainUser" :label="t('manual.mainUser')" :error="missingError('mainUser')" mono />
      </div>
    </UiSection>
    <UiSection :title="t('manual.sectionData')">
      <div class="protect-manual__grid">
        <UiTextField v-model="form.dataPath" :label="t('manual.dataPath')" :error="missingError('dataPath')" mono />
        <UiTextField v-model="form.dataVolume" :label="t('manual.dataVolume')" mono />
      </div>
    </UiSection>
    <UiSection :title="t('manual.sectionStartup')" :description="t('manual.sectionStartupText')">
      <UiTextField
        v-model="form.command"
        :label="t('manual.command')"
        :note="t('manual.optionalCommand')"
        :hint="t('manual.commandHint')"
        multiline
        mono
      />
      <UiTextField v-model="form.arguments" :label="t('manual.arguments')" multiline mono />
      <UiCheckbox v-model="form.onNetwork" :label="t('manual.onNetwork')" />
    </UiSection>
    <div class="protect-manual__end">
      <ErrorMessage :code="error" />
      <div class="actions">
        <UiButton type="submit" variant="primary" :loading="busy">{{ t("manual.check") }}</UiButton>
        <UiButton variant="ghost" :to="{ name: 'databases' }">{{ t("kit.cancel") }}</UiButton>
        <span v-if="missing.size > 0" class="protect__reason protect__reason--err" role="alert">
          {{ t("manual.fillEach") }}
        </span>
      </div>
    </div>
  </form>
  <ErrorMessage v-else-if="check === undefined" :code="error" />
  <template v-else>
    <UiSection
      class="protect__section"
      :title="t('protect.stepDatabase')"
      :description="
        manual ? t('protect.stepDatabaseManual') : t('protect.stepDatabaseRead', { platform: platformName })
      "
      :step="{ number: 1, state: steps.database }"
    >
      <div class="stack-sm">
        <UiProperties>
          <UiProperty :label="t('protect.image')"
            ><span class="mono">{{ check.image }}</span></UiProperty
          >
          <UiProperty :label="t('protect.server')">{{ server(check.serverName) }}</UiProperty>
          <UiProperty v-if="place" :label="t('protect.place')">{{ place }}</UiProperty>
        </UiProperties>
        <UiBanner v-if="check.protection" tone="info">{{ t("protect.already") }}</UiBanner>
        <UiBanner v-if="check.detached" tone="err">{{ t("protect.detached") }}</UiBanner>
        <UiBanner v-if="!check.mainPasswordKnown" tone="err">{{ t("protect.mainPasswordMissing") }}</UiBanner>
      </div>
    </UiSection>

    <UiSection
      class="protect__section"
      :title="t('protect.agent')"
      :description="t('protect.agentText')"
      :step="{ number: 2, state: steps.agent }"
    >
      <p v-if="blocked" class="subtle small">{{ t("protect.reasonBlocked", { platform: platformName }) }}</p>
      <div v-else-if="check.serverAmbiguous" class="stack-sm">
        <UiBanner tone="err">{{ t("protect.serverAmbiguous") }}</UiBanner>
        <ErrorMessage :code="error" />
        <div class="actions">
          <UiButton icon="restore" :loading="busy" @click="checkAgain">{{ t("protect.checkAgain") }}</UiButton>
        </div>
      </div>
      <form v-else-if="check.agent === null && asking" class="stack-sm" @submit.prevent="answerServer">
        <p class="protect__question">{{ t("protect.serverQuestion") }}</p>
        <p class="subtle">{{ t("protect.serverQuestionIntro") }}</p>
        <!-- One answer among the agents asked about and another server: radio buttons up to six, as the kit's rule says,
             a select up to a dozen, a searchable list beyond. -->
        <UiRadioGroup
          v-if="serverOptions.length <= 6"
          v-model="serverAnswer"
          :label="t('protect.serverQuestion')"
          :options="serverOptions"
        />
        <UiSelect
          v-else-if="serverOptions.length <= 12"
          :model-value="serverAnswer"
          :label="t('protect.serverQuestion')"
          :options="serverOptions"
          @update:model-value="(value) => (serverAnswer = value ?? '')"
        />
        <UiCombobox
          v-else
          :model-value="serverAnswer"
          :label="t('protect.serverQuestion')"
          :options="serverOptions"
          @update:model-value="(value) => (serverAnswer = typeof value === 'string' ? value : '')"
        />
        <ErrorMessage :code="error" />
        <div class="actions">
          <UiButton type="submit" variant="primary" :loading="busy" :disabled="serverAnswer === ''">
            {{ t("protect.serverAnswer") }}
          </UiButton>
        </div>
      </form>
      <div v-else-if="check.agent === null && !manual" class="stack-sm">
        <p class="subtle small">{{ t("protect.agentWithProtection") }}</p>
        <UiDisclosure :label="t('protect.agentOptions')">
          <UiSecretField
            ref="heartbeat"
            :label="t('protect.heartbeat')"
            :note="t('protect.optionalHeartbeat')"
            :hint="t('protect.heartbeatHint')"
            mono
          />
        </UiDisclosure>
      </div>
      <form v-else-if="check.agent === null" class="stack-sm" @submit.prevent="askInstall">
        <p class="subtle small">{{ t("protect.agentNone") }}</p>
        <UiSecretField
          ref="heartbeat"
          :label="t('protect.heartbeat')"
          :note="t('protect.optionalHeartbeat')"
          :hint="t('protect.heartbeatHint')"
          mono
        />
        <ErrorMessage v-if="confirming === undefined" :code="error" />
        <div class="actions">
          <UiButton type="submit" variant="primary" :loading="busy && confirming === undefined">
            {{ t("protect.install") }}
          </UiButton>
          <span v-if="!masterKept" class="protect__reason">
            <UiIcon name="key" :size="14" />{{ t("protect.masterKeyAsked") }}
          </span>
        </div>
      </form>
      <div v-else-if="check.agent.state === 'installing'" class="protect__agent">
        <UiStatus tone="info">{{ t("protect.installing") }}</UiStatus>
        <UiButton
          v-if="installation"
          variant="ghost"
          size="sm"
          :to="{ name: 'procedure', params: { id: installationId } }"
        >
          {{ t("protect.seeInstall") }}<UiIcon name="chevronRight" :size="14" />
        </UiButton>
      </div>
      <div v-else class="protect__agent">
        <span class="protect__installed">
          <UiStatus tone="ok">{{ t("protect.agentReady") }}</UiStatus>
          <span v-if="agent" class="mono subtle small">{{ agent.resourceName }}</span>
        </span>
        <UiRelativeTime v-if="agent" :time="agent.createdAt" class="subtle small" />
      </div>
    </UiSection>

    <UiSection
      v-if="!check.protection"
      class="protect__section"
      :title="t('protect.checks')"
      :description="t('protect.checksText')"
      :step="{ number: 3, state: steps.protect }"
    >
      <form class="stack-sm protect__form" @submit.prevent="askProtection">
        <p v-if="!agentReady || blocked" class="subtle small">{{ t("protect.onceAgent") }}</p>
        <template v-else>
          <UiBanner v-if="check.restoreRisk" tone="warn" data-testid="restore-risk">{{ restoreRiskText }}</UiBanner>
          <UiCheckbox v-if="check.restoreRisk" v-model="riskAccepted" :label="t('protect.restoreRiskAgree')" />
          <div class="protect__version">
            <UiTextField v-model="version" :label="t('protect.version')" :hint="t('protect.versionHint')" mono />
          </div>
          <template v-if="generalDays !== null">
            <UiNumberField
              v-model="keepDays"
              :label="t('ownRetention.protectLabel')"
              :unit="t('settings.keepDaysUnit')"
              :hint="t('ownRetention.protectHint', { days: daysText(generalDays, t) })"
              :min="1"
              :max="Math.max(generalDays - 1, check.retention.ownKeepDays ?? 1)"
            />
            <ErasureDelay class="protect__delay" :keep-days="keptDays" :margins="check.retention.margins" />
          </template>
          <UiSecretField
            v-if="manual"
            ref="mainPassword"
            :label="t('manual.mainPassword')"
            :hint="t('manual.mainPasswordHint')"
            mono
          />
          <ErrorMessage v-if="confirming === undefined" :code="error" />
        </template>
        <div class="actions">
          <UiButton type="submit" variant="primary" icon="shield" :disabled="protectReason !== undefined">
            {{ t("protect.submit") }}
          </UiButton>
          <span v-if="protectReason" class="protect__reason">{{ protectReason }}</span>
        </div>
      </form>
    </UiSection>

    <UiDialog
      :open="confirming !== undefined"
      :title="confirmTitle"
      :description="confirmText"
      @update:open="(open) => (confirming = open ? confirming : undefined)"
    >
      <form id="protect-confirm" class="stack-sm" @submit.prevent="confirm">
        <UiProperties v-if="confirming === 'protect' && place">
          <UiProperty :label="t('protect.place')">{{ place }}</UiProperty>
        </UiProperties>
        <UiBulletList v-if="confirming === 'protect'" :groups="[{ items: consequences }]" />
        <template v-if="masterKeyAsked">
          <p v-if="confirming === 'protect'" class="subtle small">{{ t("protect.masterKeyHint") }}</p>
          <MasterKeyInput ref="masterKey" name="protect-master-key" />
        </template>
        <ErrorMessage :code="error" />
      </form>
      <template #actions>
        <UiButton variant="ghost" :disabled="busy" @click="confirming = undefined">{{ t("kit.cancel") }}</UiButton>
        <UiButton variant="primary" :loading="busy" data-testid="protect-confirm" @click="confirm">{{
          confirmLabel
        }}</UiButton>
      </template>
    </UiDialog>
  </template>
</template>

<style scoped>
.protect-manual__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.protect-manual__grid--port {
  grid-template-columns: minmax(0, 1fr) minmax(0, 140px);
}

.protect-manual__wide {
  grid-column: 1 / -1;
}

.protect-manual :deep(.ui-section__body) {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 560px;
}

.protect-manual__end {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 24px 0;
  border-top: 1px solid var(--line);
}

@media (width > 760px) {
  .protect-manual__end {
    padding-left: calc(260px + 32px);
  }
}

.protect__question {
  margin: 0;
  font-weight: 600;
}

.protect__agent {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  max-width: 560px;
}

.protect__installed {
  display: inline-flex;
  align-items: center;
  gap: 16px;
}

.protect__version :deep(.ui-input) {
  max-width: 200px;
}

.protect__delay {
  padding-bottom: 8px;
}

.protect__form {
  max-width: 560px;
}

.protect__reason {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}

.protect__reason--err {
  color: var(--err);
}

@media (width <= 760px) {
  .protect-manual__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (width > 760px) {
  .page-head {
    margin-bottom: 28px;
  }
}

.protect__section :deep(.ui-section__body) {
  max-width: 560px;
}
</style>
