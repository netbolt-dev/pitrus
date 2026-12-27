<script setup lang="ts">
// The version of Pitrus (docs/adr/0058): the one that runs, the newest one, and the update from one to the other, which
// the platform makes. The update replaces the server that serves this page: the page asks for it, waits while nothing
// answers, and opens again once the new version does. Without a key that sees Pitrus's own service, or by hand, it says
// what to change on the platform. On a phone, it tells of the update, which is made on a computer (docs/adr/0053). The
// agents keep their version: the page says how many are behind the version that runs (docs/adr/0059).
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { type AgentSummary, api, type ErrorCode, type UpdateStatus } from "../api.js";
import AgentsBehind from "../components/AgentsBehind.vue";
import ErrorMessage from "../components/ErrorMessage.vue";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/index.js";
import { remembersKeys, withPlatformKey } from "../keys/handover.js";
import {
  UiBanner,
  UiBulletList,
  UiButton,
  UiCard,
  UiCopyValue,
  UiPageHeader,
  UiProperties,
  UiProperty,
  UiSkeleton,
  useNarrow,
} from "../kit/index.js";
import { errorCode } from "../passkeys.js";
import { platformName, state } from "../session.js";
import { recoveryGuide, versionNotes } from "../site.js";
import { useTrail } from "../trail.js";

const { t, dateTime, locale } = useTexts();
useTrail(() => [{ label: t("update.title") }]);
const narrow = useNarrow();

/** How often the page asks whether the new version answers, and how long it waits for one answer. */
const ASK_EVERY = 3_000;
const ANSWER_WITHIN = 10_000;
/** Past this, an update takes longer than it should: the page says where to look, and still waits. */
const SLOW_AFTER = 5 * 60_000;
/** What to do on each platform, in its own words (docs/adr/0027): by hand, and once for the key to see the service. */
const ON_PLATFORM: Record<string, { readonly steps: readonly MessageKey[]; readonly access: MessageKey }> = {
  dokploy: {
    steps: ["platform.dokploy.updateStep1", "platform.dokploy.updateStep2", "platform.dokploy.updateStep3"],
    access: "platform.dokploy.updateAccess",
  },
};
/** The refusals after which only the person can go on, on the platform. */
const BY_HAND = new Set<ErrorCode>(["update_service_unseen", "update_not_editable", "update_not_taken"]);

const status = ref<UpdateStatus>();
const agents = ref<AgentSummary[]>([]);
const error = ref<ErrorCode>();
const checking = ref(false);
const starting = ref(false);
/** Whether the server holds the platform's key, and whether this browser opens a sealed one without a gesture. */
const held = ref(false);
const remembers = ref(false);
/** The version this page waits for. */
const awaited = ref<string>();
const slow = ref(false);
/** The version that did not take over: the server came back in its former one. */
const missed = ref<string>();

const latest = computed(() => status.value?.latest ?? undefined);
const offered = computed(() => (status.value?.available === true ? latest.value : undefined));
const current = computed(() => status.value?.current ?? undefined);
const onPlatform = computed(() => ON_PLATFORM[platformName.value.toLowerCase()]);
/** Pitrus has no key to update itself with: the person does it on the platform. */
const byHand = computed(() => status.value?.access === "manual" || status.value?.access === null);
const showsSteps = computed(() => byHand.value || (error.value !== undefined && BY_HAND.has(error.value)));
/** A disposable key the server lacks: no browser keeps one, so the person hands it over in the settings first. */
const keyMissing = computed(() => status.value?.access === "disposable" && !held.value);
/** A first number that changes: the notes may ask for something before the update. */
const major = computed(
  () => offered.value !== undefined && offered.value.version.split(".")[0] !== current.value?.split(".")[0],
);
/** The update that ended with the former version still there, and why. */
const unfinished = computed(() => {
  const run = status.value?.run;
  if (awaited.value !== undefined) return undefined;
  if (run?.state === "stuck") return { version: run.version, text: "update.stuckText" } as const;
  const version = run?.state === "failed" ? run.version : missed.value;
  return version === undefined ? undefined : ({ version, text: "update.failedText" } as const);
});
const effects = computed(() => [
  {
    title: t("update.effects"),
    items: [
      { text: t("update.effectData"), tone: "ok" as const },
      { text: t("update.effectBackups"), tone: "ok" as const },
      { text: t("update.effectAway"), tone: "warn" as const },
      { text: t("update.effectAgents"), tone: "none" as const },
    ],
  },
]);

function read(now: UpdateStatus): void {
  status.value = now;
  // What every page tells follows what this one just read.
  if (state.installation !== undefined) {
    state.installation = {
      ...state.installation,
      updateAvailable: now.available ? (now.latest?.version ?? null) : null,
    };
  }
}

async function check(): Promise<void> {
  checking.value = true;
  error.value = undefined;
  try {
    read(await api.checkUpdate());
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    checking.value = false;
  }
}

async function load(): Promise<void> {
  void api.agents().then(
    (found) => (agents.value = found.agents),
    () => undefined,
  );
  try {
    const [now, key] = await Promise.all([api.update(), api.platformKeyStatus()]);
    held.value = key.held;
    remembers.value = await remembersKeys();
    read(now);
    if (now.run?.state === "deploying") wait(now.run.version);
    // The server has just started: its own first look comes later.
    else if (now.automatic && now.checkedAt === null) await check();
  } catch (failure) {
    error.value = errorCode(failure);
  }
}

async function start(): Promise<void> {
  const release = offered.value;
  if (release === undefined || starting.value) return;
  starting.value = true;
  error.value = undefined;
  missed.value = undefined;
  try {
    const sealed = status.value?.access === "sealed";
    const keyNeeded = !held.value && !remembers.value;
    read(await withPlatformKey((token) => api.startUpdate(release.version, token), { sealed, keyNeeded }));
    wait(release.version);
  } catch (failure) {
    error.value = errorCode(failure);
    // Forgotten since the page was read: a disposable key is then asked for again.
    if (error.value === "platform_key_needed") held.value = false;
  } finally {
    starting.value = false;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let since = 0;

function wait(version: string): void {
  awaited.value = version;
  slow.value = false;
  since = Date.now();
  ask();
}

function ask(): void {
  timer = setTimeout(() => {
    void look().then((over) => {
      if (over) awaited.value = undefined;
      else ask();
    });
  }, ASK_EVERY);
}

/** An answer within a while: a proxy may keep a request open while the server it leads to is replaced. */
async function within<T>(answer: Promise<T>): Promise<T> {
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_resolve, reject) => {
        late = setTimeout(() => {
          reject(new Error("No answer in time."));
        }, ANSWER_WITHIN);
      }),
    ]);
  } finally {
    clearTimeout(late);
  }
}

/** Whether there is nothing left to wait for. The new version there, the page opens again, from its own files. */
async function look(): Promise<boolean> {
  slow.value = Date.now() - since > SLOW_AFTER;
  try {
    const now = await within(api.update());
    if (now.current === awaited.value) {
      location.reload();
      return false;
    }
    read(now);
    if (now.run === null) missed.value = awaited.value;
    return now.run?.state !== "deploying";
  } catch (failure) {
    const code = errorCode(failure);
    // The new version may ask to sign in again, or refuse to start and say why (docs/adr/0038): its own pages do. A
    // server that does not answer is being replaced.
    const refused = (await within(api.status()).catch(() => undefined))?.refused !== undefined;
    if (refused || code === "not_signed_in" || code === "session_ended") location.reload();
    return false;
  }
}

onMounted(load);
onBeforeUnmount(() => {
  clearTimeout(timer);
});
</script>

<template>
  <UiPageHeader class="head" :title="t('update.title')" :subtitle="t('update.lead')" />
  <UiSkeleton v-if="status === undefined && error === undefined" :lines="4" />
  <ErrorMessage v-else-if="status === undefined" :code="error" />
  <div v-else class="stack page">
    <UiCard
      v-if="awaited"
      mark="running"
      role="status"
      :title="t('update.running', { version: awaited })"
      :description="t('update.runningText')"
      data-testid="update-running"
    >
      <p v-if="slow">{{ t("update.slow", { platform: platformName }) }}</p>
    </UiCard>
    <template v-else>
      <UiCard
        v-if="unfinished"
        tone="err"
        role="alert"
        :title="t('update.unfinished', { version: unfinished.version })"
        :description="t(unfinished.text, { version: current ?? '', platform: platformName })"
        data-testid="update-unfinished"
      />
      <UiBanner v-if="status.checkFailed" data-testid="update-check-failed">{{ t("update.checkFailed") }}</UiBanner>
      <AgentsBehind :agents="agents" />
      <UiCard
        v-if="offered"
        :title="t('update.offered', { version: offered.version })"
        :description="t('update.offeredText', { version: current ?? '' })"
        data-testid="update-offered"
      >
        <p v-if="major" class="major">{{ t("update.major") }}</p>
        <div class="links">
          <UiButton size="sm" icon="external" :href="versionNotes(offered.version)">{{ t("update.notes") }}</UiButton>
          <UiButton size="sm" variant="ghost" icon="external" :href="recoveryGuide(locale)">
            {{ t("update.goingBack") }}
          </UiButton>
        </div>
        <UiBulletList :groups="effects" />
        <p v-if="narrow" class="muted" data-testid="update-on-computer">{{ t("update.onComputer") }}</p>
        <template v-else>
          <ErrorMessage :code="error" />
          <UiBanner v-if="keyMissing" data-testid="update-key-missing">
            {{ t("update.keyMissing", { platform: platformName }) }}
            <template #action>
              <RouterLink :to="{ name: 'settings', hash: '#access' }">{{ t("databases.toSettings") }}</RouterLink>
            </template>
          </UiBanner>
          <p v-if="onPlatform && error === 'update_service_unseen'" data-testid="update-access">
            {{ t(onPlatform.access) }}
          </p>
        </template>
        <template v-if="!narrow && !byHand" #actions>
          <UiButton
            variant="primary"
            icon="download"
            :loading="starting"
            :disabled="keyMissing"
            data-testid="update-start"
            @click="start"
          >
            {{ t("update.start", { version: offered.version }) }}
          </UiButton>
        </template>
      </UiCard>
      <UiCard
        v-if="offered && onPlatform && showsSteps && !narrow"
        :title="t('update.byHand')"
        data-testid="update-by-hand"
      >
        <ol class="steps">
          <li v-for="step in onPlatform.steps" :key="step">{{ t(step) }}</li>
        </ol>
        <UiCopyValue :label="t('update.imageLine')" :value="`image: ${offered.image}`" />
      </UiCard>
      <UiCard
        v-if="!offered && current && latest"
        mark="done"
        :title="t('update.upToDate')"
        :description="status.automatic ? t('update.upToDateText') : t('update.upToDateTextOff')"
        data-testid="update-none"
      />
      <UiProperties>
        <UiProperty :label="t('update.current')">
          <span data-testid="update-current">{{ current ?? t("update.fromSources") }}</span>
        </UiProperty>
        <UiProperty :label="t('update.latest')">{{ latest?.version ?? t("update.unknown") }}</UiProperty>
        <UiProperty :label="t('update.checked')">
          {{ status.checkedAt === null ? t("update.never") : dateTime(status.checkedAt) }}
        </UiProperty>
      </UiProperties>
      <p v-if="!current" class="muted">{{ t("update.sourcesText") }}</p>
      <ErrorMessage v-if="!offered || narrow" :code="error" />
      <div class="actions">
        <UiButton size="sm" icon="refresh" :loading="checking" data-testid="update-check" @click="check">
          {{ t("update.check") }}
        </UiButton>
      </div>
    </template>
  </div>
</template>

<style scoped>
.head {
  margin-bottom: 24px;
}

.page {
  max-width: 760px;
}

.links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.major {
  color: var(--warn);
}

.steps {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding-left: 18px;
}
</style>
