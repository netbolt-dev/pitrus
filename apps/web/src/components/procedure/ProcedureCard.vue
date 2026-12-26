<script setup lang="ts">
// The card beside the steps of a procedure (docs/adr/0027), by its state: ready to start; under way on the server,
// which goes on without the page; waiting for its agent, which the page looks at again, with how long to wait; the notices to agree to; why it
// is blocked, with the resource in cause; why it stopped; a step held by another session; and what a finished or
// cleaned-up procedure did. "Start", then "Resume", and "Clean up" act on it. A panel names the start (`start`), says
// what to do before it (`readyTitle`, `readyText`) and what it did (`finishedTitle`, `finishedText`, the slots
// `finished` and `finished-actions`); a step the person acts on has its own card, and a switchover's confirmation too
// (`confirmOwn`). What the engine noted of the database follows, each with its remedy.
import { computed } from "vue";

import { imageVersion } from "../../agent-version.js";
import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import { UiBanner, UiBulletList, UiButton, UiCard, UiCheckbox, UiText } from "../../kit/index.js";
import { useProcedurePage } from "./context.js";
import { BLOCKED, undoKey } from "./words.js";

const props = withDefaults(
  defineProps<{
    procedure: ProcedureView;
    start?: string | undefined;
    readyTitle?: string | undefined;
    readyText?: string | undefined;
    finishedTitle?: string | undefined;
    finishedText?: string | undefined;
    confirmOwn?: boolean;
  }>(),
  {
    start: undefined,
    readyTitle: undefined,
    readyText: undefined,
    finishedTitle: undefined,
    finishedText: undefined,
    confirmOwn: false,
  },
);
defineSlots<{ finished?: () => unknown; "finished-actions"?: () => unknown }>();
const { t } = useTexts();
const { busy, agreed, cleaning, open, resumable, cleanable, keyAsked, platform, run } = useProcedurePage();

const platformName = computed(() => platform.value ?? t("procedure.platform"));
const database = computed(() => props.procedure.subject.database ?? props.procedure.restored?.databaseName ?? "");
const startLabel = computed(() =>
  props.procedure.state !== "ready" ? t("procedure.resume") : (props.start ?? t("procedure.start")),
);

/** What a running procedure is doing, in a few words, by its kind. */
const RUNNING = {
  "install-agent": "procedure.runningInstall",
  "update-agent": "procedure.runningUpdateAgent",
  activate: "procedure.runningActivate",
  deactivate: "procedure.runningDeactivate",
  restore: "procedure.runningRestore",
  discard: "procedure.runningDiscard",
  "copy-back-check": "procedure.runningCheck",
  "copy-back": "procedure.runningCopyBack",
  repoint: "procedure.runningRepoint",
} as const satisfies Record<ProcedureView["kind"], MessageKey>;

const NOTICES: Record<string, { key: MessageKey; tone: "warn" | "info" }> = {
  restart: { key: "procedure.noticeRestart", tone: "warn" },
  "connection-strings": { key: "procedure.noticeConnectionStrings", tone: "info" },
};
const notices = computed(() =>
  (props.procedure.detail?.notices ?? []).flatMap((notice) => {
    const shown = NOTICES[notice];
    return shown === undefined ? [] : [shown];
  }),
);

/** A restore whose job failed: its check may have refused the image, or the main password may have changed. */
const restoreFailed = computed(
  () => props.procedure.kind === "restore" && props.procedure.detail?.reason === "job-failed",
);
const blockedReason = computed(() => {
  const reason = props.procedure.detail?.reason;
  return reason === undefined
    ? ""
    : t(BLOCKED[reason] ?? "procedure.blockedNotFound", { platform: platformName.value });
});
/** Why the procedure stopped: with the server, on a key, on the platform's limit, or on an error. */
const interrupted = computed(() => {
  const why = props.procedure.detail?.error;
  if (why === "ServerStopped") return { title: t("procedure.stoppedTitle"), text: t("procedure.interruptedByStop") };
  if (why === "platform_rate_limited") {
    return { title: t("procedure.stoppedTitle"), text: t("procedure.interruptedForLimit") };
  }
  if (why === "platform_key_needed" || why === "signing_key_needed" || why === "chain_keys_needed") {
    return { title: t("procedure.stoppedTitle"), text: t("procedure.interruptedForKey") };
  }
  const hint =
    props.procedure.kind !== "update-agent"
      ? "procedure.interruptedHint"
      : props.procedure.goingBack
        ? "procedure.interruptedGoBack"
        : "procedure.interruptedUpdate";
  return { title: t("procedure.interruptedTitle"), text: t(hint, { platform: platformName.value }) };
});
/** For the update of an agent, the version it goes back to: the one its clean-up deploys. */
const former = computed(() => ({ version: imageVersion(props.procedure.versions?.from ?? "") }));
const undoLabel = computed(() => t(undoKey(props.procedure), former.value));
/** Undoes the procedure once the person agreed in the dialog, or goes on with a way back they agreed to. */
function undo(): void {
  if (props.procedure.goingBack) void run(false);
  else cleaning.value = true;
}
const runningTitle = computed(() =>
  t(RUNNING[props.procedure.kind], {
    platform: platformName.value,
    database: database.value,
    version: imageVersion(props.procedure.versions?.to ?? ""),
  }),
);
/** The title of a procedure at work: what it does, or its clean-up. */
const busyTitle = computed(() => {
  if (props.procedure.state !== "cleaning-up") return runningTitle.value;
  return props.procedure.goingBack ? t("procedure.goingBackTitle", former.value) : t("procedure.cleaningUpTitle");
});
/** What the engine noted of the database at the steps done, each with its remedy. */
const notes = computed(() => props.procedure.finished.flatMap((step) => step.notes ?? []));
const cleanedUp = computed(() => {
  if (props.procedure.goingBack) {
    return { title: t("procedure.wentBackTitle", former.value), text: t("procedure.wentBack") };
  }
  const text =
    props.procedure.kind === "restore"
      ? t("procedure.cleanedUpRestore", { database: database.value })
      : t("procedure.cleanedUp");
  return { title: t("procedure.cleanedUpTitle"), text };
});
</script>

<template>
  <UiCard
    v-if="procedure.state === 'ready'"
    :title="readyTitle ?? t('procedure.readyTitle')"
    :description="readyText ?? t('procedure.intro')"
  >
    <template #actions>
      <UiButton
        v-if="resumable"
        :variant="keyAsked ? 'secondary' : 'primary'"
        :loading="busy"
        data-testid="procedure-run"
        @click="run(false)"
      >
        {{ startLabel }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="undo">{{ undoLabel }}</UiButton>
    </template>
  </UiCard>

  <UiCard
    v-else-if="procedure.state === 'running' || procedure.state === 'cleaning-up'"
    mark="running"
    :title="busyTitle"
    :description="t('procedure.runningHint')"
  />

  <UiCard
    v-else-if="procedure.state === 'waiting'"
    mark="running"
    :title="t('procedure.waitingTitle')"
    :description="t('procedure.waitingHint', { platform: platformName })"
  >
    <template #actions>
      <UiButton v-if="resumable" variant="secondary" :loading="busy" data-testid="procedure-run" @click="run(false)">
        {{ t("procedure.resume") }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="undo">{{ undoLabel }}</UiButton>
    </template>
  </UiCard>

  <UiCard
    v-else-if="procedure.state === 'unconfirmed' && !confirmOwn"
    :title="t('procedure.agreeTitle')"
    data-testid="procedure-agreement"
  >
    <UiBanner v-for="notice in notices" :key="notice.key" :tone="notice.tone">{{ t(notice.key) }}</UiBanner>
    <UiCheckbox v-model="agreed" :label="t('procedure.agree')" />
    <template #actions>
      <UiButton
        v-if="resumable"
        :variant="keyAsked ? 'secondary' : 'primary'"
        :loading="busy"
        :disabled="!agreed"
        data-testid="procedure-run"
        @click="run(true)"
      >
        {{ startLabel }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="undo">{{ undoLabel }}</UiButton>
    </template>
  </UiCard>

  <template v-else-if="procedure.state === 'blocked' && restoreFailed">
    <UiBanner tone="err">{{ t("procedure.restoreJobFailed", { platform: platformName }) }}</UiBanner>
    <UiCard :title="t('procedure.whatToDo')" data-testid="procedure-blocked">
      <UiBulletList
        :groups="[
          {
            items: [
              { text: t('procedure.restoreImageRefused') },
              { text: t('procedure.restorePasswordChanged', { database }) },
            ],
          },
        ]"
      />
      <template #actions>
        <UiButton v-if="cleanable" variant="primary" :disabled="busy" @click="undo">{{ undoLabel }}</UiButton>
        <UiButton v-if="resumable" variant="ghost" :loading="busy" data-testid="procedure-run" @click="run(false)">
          {{ t("procedure.resume") }}
        </UiButton>
      </template>
    </UiCard>
  </template>

  <UiCard
    v-else-if="procedure.state === 'blocked'"
    tone="err"
    :title="t('procedure.blockedTitle')"
    data-testid="procedure-blocked"
  >
    <p>{{ blockedReason }}</p>
    <p v-if="procedure.detail?.resource" class="mono" data-testid="blocked-resource">{{ procedure.detail.resource }}</p>
    <p class="subtle">{{ t("procedure.blockedHint") }}</p>
    <template #actions>
      <UiButton
        v-if="resumable"
        :variant="keyAsked ? 'secondary' : 'primary'"
        :loading="busy"
        data-testid="procedure-run"
        @click="run(false)"
      >
        {{ t("procedure.resume") }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="undo">{{ undoLabel }}</UiButton>
    </template>
  </UiCard>

  <UiCard
    v-else-if="procedure.state === 'interrupted'"
    tone="err"
    :title="interrupted.title"
    :description="interrupted.text"
  >
    <template #actions>
      <UiButton
        v-if="resumable"
        :variant="keyAsked ? 'secondary' : 'primary'"
        :loading="busy"
        data-testid="procedure-run"
        @click="run(false)"
      >
        {{ t("procedure.resume") }}
      </UiButton>
      <UiButton
        v-if="cleanable"
        :variant="procedure.goingBack && !keyAsked ? 'primary' : 'ghost'"
        :disabled="busy"
        @click="undo"
        >{{ undoLabel }}</UiButton
      >
    </template>
  </UiCard>

  <UiCard
    v-else-if="procedure.state === 'awaiting-person' && open"
    :title="t('procedure.elsewhereTitle')"
    :description="t('procedure.awaitingElsewhere')"
  >
    <template #actions>
      <UiButton
        v-if="resumable"
        :variant="keyAsked ? 'secondary' : 'primary'"
        :loading="busy"
        data-testid="procedure-run"
        @click="run(false)"
      >
        {{ t("procedure.resume") }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="undo">{{ undoLabel }}</UiButton>
    </template>
  </UiCard>

  <UiCard
    v-else-if="procedure.state === 'finished'"
    mark="done"
    :title="finishedTitle ?? t('procedure.finishedTitle')"
    :description="finishedText ?? t('procedure.finished')"
    data-testid="procedure-finished"
  >
    <slot name="finished" />
    <template #actions>
      <slot name="finished-actions">
        <UiButton :to="{ name: 'databases' }">{{ t("procedure.toDatabases") }}</UiButton>
      </slot>
    </template>
  </UiCard>

  <UiCard
    v-else-if="procedure.state === 'cleaned-up'"
    :title="cleanedUp.title"
    :description="cleanedUp.text"
    data-testid="procedure-cleaned-up"
  >
    <template #actions>
      <UiButton
        v-if="procedure.kind === 'restore' && procedure.restored"
        variant="primary"
        :to="{ name: 'restore-database', params: { id: procedure.restored.databaseId } }"
      >
        {{ t("procedure.restoreAgain") }}
      </UiButton>
      <UiButton v-if="procedure.kind === 'update-agent'" :to="{ name: 'agents' }">{{
        t("procedure.toAgents")
      }}</UiButton>
      <UiButton v-else :to="{ name: 'databases' }">{{ t("procedure.toDatabases") }}</UiButton>
    </template>
  </UiCard>

  <UiCard v-for="note in notes" :key="note.setting" :title="t('procedure.noteTitle', { platform: platformName })" label>
    <UiText text="procedure.noteSecretCommandInFile" tag="p" data-testid="procedure-note">
      <template #setting
        ><code class="mono">{{ note.setting }}</code></template
      >
    </UiText>
    <p class="subtle">{{ t("procedure.noteSecretCommandRemedy") }}</p>
  </UiCard>
</template>
