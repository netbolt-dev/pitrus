<script setup lang="ts">
// The panel of the check of a copy back (docs/adr/0037), which changes nothing: the steps of every procedure; in
// manual mode, the logs of the check task of its job, which the person copies from the platform; and, once finished,
// what the check found, each finding with its tone, or why a copy back would be refused; and the copy back planned
// from it.
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

import { api, type ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { type BulletItem, UiBanner, UiBulletList, UiButton, UiCard, UiCheckbox } from "../../kit/index.js";
import { withKeys } from "../../keys/handover.js";
import { lightConfirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import { copyBackRefusals, shownSession, size } from "../../switchover.js";
import { useProcedurePage } from "./context.js";
import type { InstructionLogs } from "./instruction.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";
import ProcedureTell from "./ProcedureTell.vue";

const props = defineProps<{ procedure: ProcedureView }>();
const { t, locale } = useTexts();
const router = useRouter();
const { id, error, busy } = useProcedurePage();

/** When the shown step checks a copy back: its job's check task prints what it found. */
const logs = computed<InstructionLogs | undefined>(() => {
  const pending = props.procedure.pending;
  return props.procedure.state === "awaiting-person" && pending?.kind === "apply" && pending.step === "check"
    ? { label: "switchover.checkLogs", hint: "switchover.checkLogsHint", testid: "check-logs" }
    : undefined;
});

/** What a finished check of a copy back found, and why a copy back would be refused, if it would. */
const found = computed(() => {
  const shown = props.procedure;
  if (shown.state !== "finished") return undefined;
  const check = shown.detail?.check;
  if (check === undefined) return null;
  const words = { t, locale: locale.value };
  const database = shown.subject.database ?? shown.restored?.databaseName ?? "";
  const space: BulletItem =
    check.space.freeBytes === undefined
      ? { text: t("switchover.checkSpaceUnknown"), tone: "warn", kind: "space" }
      : {
          text: t("switchover.checkSpace", {
            free: size(check.space.freeBytes, words),
            needed: size(check.space.neededBytes, words),
          }),
          tone: check.space.freeBytes < check.space.neededBytes ? "err" : "ok",
          kind: "space",
        };
  const more = check.removedCount - check.removed.length;
  const items: BulletItem[] = [
    ...check.databases.map((copied): BulletItem => ({
      text: t("switchover.copiedDatabaseLabel", { name: copied.name }),
      aside: size(copied.restoredBytes, words),
      note: t("switchover.copiedOriginal", { size: size(copied.originalBytes, words) }),
      tone: "none",
      kind: "database",
    })),
    check.removedCount === 0
      ? { text: t("switchover.checkNoRemoved"), tone: "ok", kind: "removed" }
      : {
          text:
            check.removedCount === 1
              ? t("switchover.checkRemovedOne")
              : t("switchover.checkRemoved", { count: check.removedCount }),
          tone: "warn",
          kind: "removed",
          details: [
            ...check.removed.map((object) =>
              t("switchover.removedObject", { database: object.database, kind: object.kind, name: object.name }),
            ),
            ...(more > 0 ? [t("switchover.more", { count: more })] : []),
          ],
        },
    check.sessions.length === 0
      ? { text: t("switchover.checkNoSessions", { database }), tone: "ok", kind: "sessions" }
      : {
          text: t("switchover.checkSessions", { count: check.sessions.length, database }),
          tone: "warn",
          kind: "sessions",
          details: check.sessions.map((session) => shownSession(session, words)),
        },
    space,
  ];
  return { check, items, refusals: copyBackRefusals(check, words) };
});
const copyAgain = ref(false);

/** Plans the copy back from this check, then follows it. */
async function copyBack(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const { procedureId } = await withKeys((token) => api.copyBack(id.value, copyAgain.value, token), {
      procedure: props.procedure,
      confirmation: await lightConfirmation(),
    });
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

/** Plans another check of the same copy, then follows it. */
async function checkAgain(): Promise<void> {
  const restored = props.procedure.restored;
  if (restored == null) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    const { procedureId } = await withKeys(() => api.checkCopyBack(restored.id));
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction :logs="logs" />
  <ProcedureTell :procedure="procedure" />

  <template v-if="found === null">
    <UiBanner tone="warn">{{ t("switchover.checkMissing") }}</UiBanner>
    <div class="actions">
      <UiButton icon="refresh" :disabled="busy" @click="checkAgain">{{ t("switchover.checkAgain") }}</UiButton>
    </div>
  </template>
  <template v-else-if="found && found.refusals.length > 0">
    <UiBanner tone="err" data-testid="copy-back-refused">{{ t("switchover.checkRefused") }}</UiBanner>
    <UiCard :title="t('switchover.refusedTitle')" data-testid="copy-back-check">
      <UiBulletList
        :groups="[{ tone: 'err', items: found.refusals.map(({ text, items }) => ({ text, details: [...items] })) }]"
      />
      <template #actions>
        <UiButton icon="refresh" :disabled="busy" @click="checkAgain">{{ t("switchover.checkAgain") }}</UiButton>
        <UiButton variant="ghost" :to="{ name: 'databases' }">{{ t("procedure.toDatabases") }}</UiButton>
      </template>
    </UiCard>
  </template>
  <UiCard
    v-else-if="found"
    :title="t('switchover.checkTitle')"
    :description="t('switchover.checkIntro')"
    data-testid="copy-back-check"
  >
    <UiBulletList :groups="[{ items: found.items }]" rows />
    <UiCheckbox
      v-if="found.check.alreadyCopied.length > 0"
      v-model="copyAgain"
      :label="t('switchover.copyAgain')"
      :hint="t('switchover.copyAgainHint')"
    />
    <template #actions>
      <UiButton variant="primary" :loading="busy" data-testid="copy-back" @click="copyBack">
        {{ t("switchover.copyBackPlan") }}
      </UiButton>
      <UiButton variant="ghost" :disabled="busy" @click="checkAgain">{{ t("switchover.checkAgain") }}</UiButton>
    </template>
  </UiCard>
  <ProcedureCard
    v-else
    :procedure="procedure"
    :start="t('switchover.checkStart')"
    :ready-title="t('switchover.checkReadyTitle')"
    :ready-text="t('switchover.checkReadyText')"
  />
</template>
