<script setup lang="ts">
// The panel of a switchover (docs/adr/0037), a copy back or a repoint: it first shows its warnings, in three groups
// (what is lost, what it does or changes, what stays or what the copy becomes), then asks for the original's name,
// typed, which the server compares again; the steps on the applications are the person's, in every mode, who says each
// done: the clients the check found connected, for a copy back; the host and port to copy, for a repoint. Its other
// steps are those of every procedure.
import { computed, ref } from "vue";

import { api, type PersonAction, type ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import {
  type BulletGroup,
  type BulletItem,
  UiBulletList,
  UiButton,
  UiCard,
  UiConfirmDialog,
  UiCopyValue,
  UiProperties,
  UiProperty,
} from "../../kit/index.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { shownSession, shownWarnings } from "../../switchover.js";
import DatabasePlace from "../DatabasePlace.vue";
import ErrorMessage from "../ErrorMessage.vue";
import { useProcedurePage } from "./context.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";
import ProcedureTell from "./ProcedureTell.vue";
import { shortMinute } from "./time.js";

const props = defineProps<{ procedure: ProcedureView }>();
const { t, locale } = useTexts();
const { id, error, busy, cleanable, cleaning, keyAsked, load, run } = useProcedurePage();

/** The groups of the warnings a switchover shows before its confirmation: what is lost, what it does, what stays. */
const GROUPS: Record<"copy-back" | "repoint", Record<string, "lost" | "does" | "stays">> = {
  "copy-back": {
    "later-writes-lost": "lost",
    "writes-during-check-lost": "lost",
    "instance-kept": "stays",
  },
  repoint: {
    "later-writes-lost": "lost",
    "settings-given-back": "stays",
    "kept-off-for-good": "stays",
    "nothing-kept-off": "stays",
    "first-backup-pending": "stays",
  },
};
const TONES = { lost: "err", does: "warn", stays: "ok" } as const;

/** For a switchover that waits for its confirmation: the original's name to type, and the warnings to read first. */
const confirming = computed(() => {
  const shown = props.procedure;
  const expected = shown.detail?.expected;
  if (shown.state !== "unconfirmed" || expected === undefined) return undefined;
  const words = { t, locale: locale.value };
  const kind = shown.kind === "repoint" ? "repoint" : "copy-back";
  const warnings = shownWarnings(shown.detail?.warnings ?? [], expected, words);
  const group = (name: "lost" | "does" | "stays"): BulletItem[] =>
    warnings
      .filter((warning) => (GROUPS[kind][warning.kind] ?? "does") === name)
      .map((warning) => ({ text: warning.text, details: warning.items, kind: warning.kind }));
  const stays = kind === "copy-back" ? [...group("stays"), { text: t("switchover.copyStays") }] : group("stays");
  const titles =
    kind === "copy-back"
      ? { lost: t("switchover.groupLost"), does: t("switchover.groupCopyBack"), stays: t("switchover.groupStays") }
      : {
          lost: t("switchover.groupLost"),
          does: t("switchover.groupOriginal", { name: expected }),
          stays: t("switchover.groupCopy"),
        };
  const groups: BulletGroup[] = (["lost", "does", "stays"] as const)
    .map((name) => ({ title: titles[name], tone: TONES[name], items: name === "stays" ? stays : group(name) }))
    .filter((item) => item.items.length > 0);
  return { expected, groups };
});
const confirmOpen = ref(false);
const target = computed(() => {
  const restored = props.procedure.restored;
  return restored === null ? "" : shortMinute(restored.target, { t, locale: locale.value });
});
/** The title of the typed confirmation, naming the copy and the original, and what it cannot undo. */
const confirmTitle = computed(() => {
  const shown = props.procedure;
  const name = shown.restored?.name ?? "";
  return shown.kind === "copy-back"
    ? t("switchover.confirmCopyBackTitle", { name, original: confirming.value?.expected ?? "" })
    : t("switchover.confirmRepointTitle", { name });
});
const confirmDescription = computed(() => {
  const values = { name: confirming.value?.expected ?? "", target: target.value };
  return props.procedure.kind === "copy-back"
    ? t("switchover.confirmCopyBackDescription", values)
    : t("switchover.confirmRepointDescription", values);
});
/** The button that opens the typed confirmation. */
const confirmOpener = computed(() =>
  props.procedure.kind === "copy-back"
    ? t("switchover.copyBackInto", { database: confirming.value?.expected ?? "" })
    : t("switchover.repointApplications"),
);
/** The start of a switchover, which plans it. */
const start = computed(() =>
  props.procedure.kind === "copy-back" ? t("switchover.copyBackPlan") : t("switchover.repointPlan"),
);
/** What a finished switchover did. */
const finished = computed(() => {
  const database = props.procedure.subject.database ?? props.procedure.restored?.databaseName ?? "";
  return props.procedure.kind === "copy-back"
    ? { title: t("switchover.copyBackDoneTitle", { database }), text: t("switchover.copyBackDone") }
    : {
        title: t("switchover.repointDoneTitle", { name: props.procedure.restored?.name ?? "" }),
        text: t("switchover.repointDone", { database }),
      };
});

/**
 * Runs the switchover with the name typed, which the server and the shell compare again. The page stays busy, and the
 * dialog open, until the procedure is read again: before, it would still offer to confirm what is already confirmed.
 */
async function confirmSwitchover(typed: string): Promise<void> {
  busy.value = true;
  error.value = undefined;
  let close: boolean;
  try {
    await api.confirmProcedure(id.value, typed, await confirmation("switchover"));
    close = true;
  } catch (failure) {
    error.value = errorCode(failure);
    // A key the run needs is handed over from the page, behind the dialog: the name is typed again after.
    close = keyAsked.value;
  }
  await load();
  if (close) confirmOpen.value = false;
  busy.value = false;
}

/** What the person is asked to do with their applications, in every mode. */
const acting = computed(() => {
  const pending = props.procedure.pending;
  return props.procedure.state === "awaiting-person" && pending?.kind === "act" ? pending : undefined;
});
function actionText(action: PersonAction): string {
  switch (action.kind) {
    case "stop-applications":
      return t("switchover.actStopApplications", { database: action.database });
    case "restart-applications":
      return t("switchover.actRestartApplications", { database: action.database });
    case "repoint-applications":
      return t("switchover.actRepointApplications", { from: action.from });
  }
}
/** The clients the check found connected to the original, which the copy back waits to see gone. */
const connected = computed(() => {
  const shown = acting.value;
  if (shown?.action.kind !== "stop-applications") return [];
  return (shown.connected ?? []).map((session) => shownSession(session, { t, locale: locale.value }));
});
async function acted(): Promise<void> {
  const shown = acting.value;
  if (shown === undefined) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    await api.reportStep(id.value, shown.step, { outcome: {} });
  } catch (failure) {
    error.value = errorCode(failure);
    busy.value = false;
    return;
  }
  busy.value = false;
  await run(false);
}
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction />
  <ProcedureTell :procedure="procedure" />

  <UiCard
    v-if="confirming"
    :title="t('switchover.confirmTitle')"
    :description="
      procedure.kind === 'copy-back' ? t('switchover.confirmIntroCopyBack') : t('switchover.confirmIntroRepoint')
    "
    data-testid="switchover-warnings"
  >
    <UiBulletList :groups="confirming.groups" />
    <template #actions>
      <UiButton variant="danger" :loading="busy" data-testid="switchover-confirm" @click="confirmOpen = true">
        {{ confirmOpener }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="cleaning = true">{{
        t("procedure.cleanUp")
      }}</UiButton>
    </template>
  </UiCard>

  <UiCard v-if="acting" :title="t('switchover.act')" data-testid="act" :data-step="acting.step">
    <p class="act-text">{{ actionText(acting.action) }}</p>
    <template v-if="connected.length > 0">
      <p class="subtle small">{{ t("switchover.connectedAtCheck") }}</p>
      <ul class="act-sessions" data-testid="act-connected">
        <li v-for="line in connected" :key="line" class="mono small">{{ line }}</li>
      </ul>
    </template>
    <UiProperties v-if="acting.action.kind === 'repoint-applications'">
      <UiProperty :label="t('manual.host')">
        <UiCopyValue :value="acting.action.host" :label="t('manual.host')" variant="inline" data-testid="act-host" />
      </UiProperty>
      <UiProperty :label="t('manual.port')">
        <UiCopyValue
          :value="String(acting.action.port)"
          :label="t('manual.port')"
          variant="inline"
          data-testid="act-port"
        />
      </UiProperty>
    </UiProperties>
    <template #actions>
      <UiButton variant="primary" icon="check" :loading="busy" data-testid="act-done" @click="acted">
        {{ t("switchover.actDone") }}
      </UiButton>
      <UiButton v-if="cleanable" variant="ghost" :disabled="busy" @click="cleaning = true">{{
        t("procedure.cleanUp")
      }}</UiButton>
    </template>
  </UiCard>

  <ProcedureCard
    :procedure="procedure"
    :start="start"
    :finished-title="finished.title"
    :finished-text="finished.text"
    confirm-own
  />

  <UiConfirmDialog
    v-if="confirming"
    v-model:open="confirmOpen"
    :title="confirmTitle"
    :description="confirmDescription"
    :name="confirming.expected"
    :confirm-label="procedure.kind === 'copy-back' ? t('switchover.confirmCopyBack') : t('switchover.confirmRepoint')"
    :busy="busy"
    @confirm="confirmSwitchover"
  >
    <UiProperties>
      <UiProperty :label="t('procedure.original')">
        <DatabasePlace :name="confirming.expected" :place="procedure.subject.place" :host="procedure.subject.host" />
      </UiProperty>
    </UiProperties>
    <ErrorMessage :code="error" />
  </UiConfirmDialog>
</template>

<style scoped>
.act-text {
  font-weight: 500;
}

.act-sessions {
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
