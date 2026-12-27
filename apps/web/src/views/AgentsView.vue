<script setup lang="ts">
// The agents (docs/adr/0027): one per server that carries protected databases, which Pitrus installs at the first
// protection of a database on that server. The heartbeat address of each is a secret: read from its input when the
// form is sent, never kept in Vue's state, never sent back. So is the secret of an agent's own key of the storage,
// limited to its folder (docs/adr/0035), which the agent takes instead of the interface's at its next procedure. An
// agent of an earlier version than the one this Pitrus installs is updated from here (docs/adr/0059), on a computer.
import { computed, onMounted, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import { imageVersion } from "../agent-version.js";
import { type AgentSummary, api, type DatabaseSummary, type ErrorCode, type Retention } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import UpdateAgentDialog from "../components/UpdateAgentDialog.vue";
import { useTexts } from "../i18n/index.js";
import {
  confirmWithToast,
  type FieldApi,
  type MenuAction,
  relativeTime,
  type TableColumn,
  UiButton,
  UiCodeBlock,
  UiDialog,
  UiEmptyState,
  UiIcon,
  UiMenu,
  UiPageHeader,
  UiSecretField,
  UiSkeleton,
  UiStatus,
  UiTable,
  UiTextField,
  UiTooltip,
  useNarrow,
} from "../kit/index.js";
import { confirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { tellApart } from "../place.js";

const { t, dateTime, locale, server } = useTexts();
const router = useRouter();
const phone = useNarrow();
const agents = ref<AgentSummary[]>([]);
/** The databases of the registry, for the names of each agent's databases. */
const databases = ref<DatabaseSummary[]>([]);
/** Databases of the same name are told apart by their place. */
const apart = computed(() => tellApart(databases.value));
const loaded = ref(false);
const error = ref<ErrorCode>();
/** The agent whose heartbeat dialog is open. */
const editing = ref<AgentSummary>();
const busy = ref(false);
const dialogError = ref<ErrorCode>();
const address = useTemplateRef<FieldApi>("address");
const editingServer = computed(() => server(editing.value?.serverName ?? null));
/** The agent whose dialog of its storage key is open, and the documents to create the key at the provider. */
const keying = ref<AgentSummary>();
const keyId = ref("");
const keySecret = useTemplateRef<FieldApi>("keySecret");
const guide = ref<Retention["guide"]>(null);
const keyingServer = computed(() => server(keying.value?.serverName ?? null));
const keyingPolicy = computed(
  () => guide.value?.agentPolicies.find((entry) => entry.agent === keying.value?.id)?.policy ?? null,
);

/** The agent whose update is asked. */
const updating = ref<AgentSummary>();
const behind = computed(() => agents.value.some((agent) => agent.updateTo !== null));

const STATES = {
  installing: ["agents.stateInstalling", "info"],
  installed: ["agents.stateInstalled", "ok"],
  retired: ["agents.stateRetired", "none"],
} as const;

const columns = computed<TableColumn[]>(() => [
  { key: "server", label: t("agents.server") },
  { key: "state", label: t("agents.state") },
  { key: "databases", label: t("agents.databases") },
  { key: "heartbeat", label: t("agents.heartbeat") },
  { key: "storageKey", label: t("agents.storageKey") },
  { key: "version", label: t("agents.version") },
  { key: "since", label: t("agents.since") },
  { key: "action", label: t("agents.moreActions"), hideLabel: true, align: "end" },
]);

/** The number of an agent's databases, in words. */
function count(agent: AgentSummary): string {
  if (agent.databases === 0) return t("agents.countNone");
  return agent.databases === 1 ? t("agents.countOne") : t("agents.count", { count: agent.databases });
}

/** The names of an agent's databases, or why it has none. */
function names(agent: AgentSummary): string {
  if (agent.state === "retired") return t("agents.namesRetired");
  const own = databases.value
    .filter((database) => database.agentId === agent.id)
    .map((database) => apart.value.get(database.id)?.label ?? database.name);
  return own.length === 0 ? t("agents.namesNone") : own.join(", ");
}

/** Since when the agent exists: relative within the day, its date before. */
function since(agent: AgentSummary): string {
  const time = new Date(agent.createdAt);
  if (Date.now() - time.getTime() < 24 * 3_600_000) return relativeTime(time, { locale: locale.value });
  const year = time.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" as const };
  return new Intl.DateTimeFormat(locale.value, { day: "numeric", month: "short", ...year }).format(time);
}

function actions(agent: AgentSummary): MenuAction[] {
  return [
    {
      label: t("agents.heartbeatAction"),
      icon: "pulse",
      confirms: true,
      select: () => {
        open(agent);
      },
    },
    { label: t("agents.storageKeyAction"), icon: "key", confirms: true, select: () => void openKey(agent) },
    { label: t("agents.showDatabases"), icon: "database", select: () => void router.push({ name: "databases" }) },
  ];
}

async function load(): Promise<void> {
  try {
    const [found, registry] = await Promise.all([
      api.agents(),
      api.databases().catch(() => ({ databases: [] as DatabaseSummary[] })),
    ]);
    agents.value = found.agents;
    databases.value = registry.databases;
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    loaded.value = true;
  }
}

onMounted(load);

async function openKey(agent: AgentSummary): Promise<void> {
  dialogError.value = undefined;
  keyId.value = agent.storageKey ?? "";
  keying.value = agent;
  guide.value = (await api.retention().catch(() => undefined))?.guide ?? null;
}

async function saveKey(clear: boolean): Promise<void> {
  const agent = keying.value;
  if (agent === undefined) {
    return;
  }
  const secretAccessKey = clear ? "" : (keySecret.value?.read().trim() ?? "");
  const accessKeyId = keyId.value.trim();
  if (!clear && (accessKeyId === "" || secretAccessKey === "")) {
    dialogError.value = "invalid_request";
    return;
  }
  busy.value = true;
  dialogError.value = undefined;
  try {
    await api.setAgentStorageKey(
      agent.id,
      clear ? null : { accessKeyId, secretAccessKey },
      await confirmation("agent"),
    );
    keySecret.value?.clear();
    keying.value = undefined;
    confirmWithToast(clear ? t("agents.storageKeyGiven") : t("agents.storageKeySaved"));
    await load();
  } catch (failure) {
    dialogError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

function open(agent: AgentSummary): void {
  dialogError.value = undefined;
  editing.value = agent;
}

async function save(clear: boolean): Promise<void> {
  const agent = editing.value;
  if (agent === undefined) {
    return;
  }
  const url = clear ? null : (address.value?.read().trim() ?? "");
  if (url === "") {
    dialogError.value = "invalid_request";
    return;
  }
  busy.value = true;
  dialogError.value = undefined;
  try {
    await api.setHeartbeat(agent.id, url, await confirmation("agent"));
    address.value?.clear();
    editing.value = undefined;
    confirmWithToast(clear ? t("agents.heartbeatCleared") : t("agents.heartbeatSaved"));
    await load();
  } catch (failure) {
    dialogError.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiPageHeader :title="t('agents.title')" :subtitle="t('agents.intro')" />
  <ErrorMessage :code="error" />
  <UiSkeleton v-if="!loaded" :lines="3" />
  <UiEmptyState v-else-if="agents.length === 0" icon="agent" :title="t('agents.empty')" :text="t('agents.emptyText')">
    <UiButton :to="{ name: 'databases' }">{{ t("agents.toDatabases") }}</UiButton>
  </UiEmptyState>
  <div v-else class="list">
    <UiTable
      framed
      :caption="t('agents.title')"
      :columns="columns"
      :rows="agents"
      :row-key="(agent) => agent.id"
      :row-attributes="(agent) => ({ 'data-agent': agent.id })"
      data-testid="agents"
    >
      <template #cell-server="{ row }">
        <strong :class="{ muted: row.state === 'retired' }">{{ server(row.serverName) }}</strong>
        <span class="subtle small mono block">{{ row.id }}</span>
      </template>
      <template #cell-state="{ row }">
        <UiStatus :tone="STATES[row.state][1]">{{ t(STATES[row.state][0]) }}</UiStatus>
      </template>
      <template #cell-databases="{ row }">
        <UiTooltip :text="names(row)">
          <span class="count" tabindex="0">{{ count(row) }}</span>
        </UiTooltip>
      </template>
      <template #cell-heartbeat="{ row }">
        <span v-if="row.state === 'retired'" class="dash" aria-hidden="true" />
        <span v-else-if="row.heartbeatSet" class="heartbeat">
          <UiIcon name="pulse" :size="14" class="heartbeat__icon" />{{ t("agents.heartbeatSet") }}
        </span>
        <span v-else class="subtle">{{ t("agents.heartbeatMissing") }}</span>
      </template>
      <template #cell-storageKey="{ row }">
        <span v-if="row.state === 'retired'" class="dash" aria-hidden="true" />
        <span v-else :class="{ muted: row.storageKey === null }">
          {{ row.storageKey === null ? t("agents.storageKeyShared") : t("agents.storageKeyOwn") }}
        </span>
      </template>
      <template #cell-version="{ row }">
        <span class="mono small">{{ imageVersion(row.image) }}</span>
        <RouterLink
          v-if="row.updating"
          :to="{ name: 'procedure', params: { id: row.updating } }"
          class="block small"
          data-testid="agent-updating"
        >
          {{ t("agents.updating") }}
        </RouterLink>
        <span v-else-if="row.updateTo" class="available small" data-testid="agent-update">
          {{ t("agents.updateTo", { version: imageVersion(row.updateTo) }) }}
          <UiButton v-if="!phone" size="sm" @click="updating = row">{{ t("agents.updateAction") }}</UiButton>
        </span>
      </template>
      <template #cell-since="{ row }">
        <UiTooltip :text="dateTime(row.createdAt)">
          <span tabindex="0">{{ since(row) }}</span>
        </UiTooltip>
      </template>
      <template #cell-action="{ row }">
        <RouterLink v-if="row.state === 'installing'" :to="{ name: 'databases' }" class="installation">
          <UiIcon name="chevronRight" :size="16" />
          <span class="visually-hidden">{{ t("agents.showInstallation") }}</span>
        </RouterLink>
        <UiMenu v-else-if="row.state === 'installed'" :label="t('agents.moreActions')" :items="actions(row)" />
      </template>
    </UiTable>
    <p class="footnote subtle small"><UiIcon name="info" :size="14" />{{ t("agents.footnote") }}</p>
    <p v-if="phone && behind" class="footnote subtle small" data-testid="agent-update-on-computer">
      <UiIcon name="info" :size="14" />{{ t("agents.updateOnComputer") }}
    </p>
  </div>

  <UiDialog
    :open="editing !== undefined"
    :title="t('agents.heartbeatTitle', { server: editingServer })"
    :description="t('agents.heartbeatIntro')"
    @update:open="(value) => (editing = value ? editing : undefined)"
  >
    <div class="stack-sm">
      <UiSecretField
        ref="address"
        :label="t('agents.heartbeatLabel')"
        :hint="editing?.heartbeatSet ? t('agents.heartbeatKept') : t('agents.heartbeatHint')"
        :kept="editing?.heartbeatSet === true"
        mono
      />
      <ErrorMessage :code="dialogError" />
    </div>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="editing = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton v-if="editing?.heartbeatSet" variant="secondary" :disabled="busy" @click="save(true)">
        {{ t("agents.heartbeatClear") }}
      </UiButton>
      <UiButton variant="primary" :loading="busy" @click="save(false)">{{ t("agents.heartbeatSave") }}</UiButton>
    </template>
  </UiDialog>

  <UiDialog
    :open="keying !== undefined"
    :title="t('agents.storageKeyTitle', { server: keyingServer })"
    :description="t('agents.storageKeyIntro')"
    @update:open="(value) => (keying = value ? keying : undefined)"
  >
    <div class="stack-sm">
      <UiCodeBlock v-if="keyingPolicy" :label="t('agents.storageKeyPolicy')" :code="keyingPolicy" />
      <UiTextField v-model="keyId" :label="t('agents.storageKeyId')" autocomplete="off" mono />
      <UiSecretField
        ref="keySecret"
        :label="t('agents.storageKeySecret')"
        :hint="keying?.storageKey ? t('agents.storageKeyKept') : undefined"
        :kept="keying?.storageKey !== null && keying?.storageKey !== undefined"
        mono
      />
      <ErrorMessage :code="dialogError" />
    </div>
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="keying = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton v-if="keying?.storageKey" variant="secondary" :disabled="busy" @click="saveKey(true)">
        {{ t("agents.storageKeyClear") }}
      </UiButton>
      <UiButton variant="primary" :loading="busy" @click="saveKey(false)">{{ t("agents.storageKeySave") }}</UiButton>
    </template>
  </UiDialog>

  <UpdateAgentDialog v-model="updating" :databases="databases" />
</template>

<style scoped>
.block {
  display: block;
}

.list {
  margin-top: 28px;
}

.count {
  font-weight: 500;
}

.available {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-top: 4px;
}

.heartbeat {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.heartbeat__icon {
  color: var(--ok);
}

/* A value an agent replaced no longer has. */
.dash::before {
  content: "\2014";
  color: var(--subtle);
}

.installation {
  display: inline-flex;
  padding: 6px;
  border-radius: 6px;
  color: var(--muted);
}

.installation:hover {
  background: var(--hover);
  color: var(--text);
}

.footnote {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
}
</style>
