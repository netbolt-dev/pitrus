<script setup lang="ts">
// The panel of an agent's installation (docs/adr/0027): the steps of every procedure, and, once the agent is
// installed, the protection it was installed for. Asked with it, the protection starts by itself when this browser
// remembers the keys (docs/adr/0054), or with one button and a passkey; else the way on goes back to the page of the
// database the person came from.
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import { UiButton } from "../../kit/index.js";
import { remembersKeys } from "../../keys/handover.js";
import { errorCode } from "../../passkeys.js";
import { planProtection } from "../../procedures/protect.js";
import { useProcedurePage } from "./context.js";
import ProcedureCard from "./ProcedureCard.vue";
import ProcedureError from "./ProcedureError.vue";
import ProcedureInstruction from "./ProcedureInstruction.vue";
import ProcedureTell from "./ProcedureTell.vue";

const props = defineProps<{ procedure: ProcedureView }>();
const { t } = useTexts();
const route = useRoute();
const router = useRouter();
const { platform, next, error } = useProcedurePage();
const planning = ref(false);
/** The database to protect once an agent's installation is finished, when the person came from its page. */
const then = computed(() => (typeof route.query.then === "string" ? route.query.then : undefined));
const finishedText = computed(() =>
  t(then.value === undefined ? "procedure.installed" : "procedure.installedThen", {
    platform: platform.value ?? t("procedure.platform"),
  }),
);

/** Plans the protection asked with the installation, then follows it. */
async function protectNext(): Promise<void> {
  const asked = next.value;
  if (asked === undefined || planning.value) return;
  planning.value = true;
  error.value = undefined;
  try {
    const procedureId = await planProtection(asked);
    next.value = undefined;
    await router.push({ name: "procedure", params: { id: procedureId } });
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    planning.value = false;
  }
}

watch(
  () => props.procedure.state,
  async (state) => {
    if (state === "finished" && next.value !== undefined && (await remembersKeys())) await protectNext();
  },
  { immediate: true },
);
</script>

<template>
  <ProcedureError :procedure="procedure" />
  <ProcedureInstruction />
  <ProcedureTell :procedure="procedure" />
  <ProcedureCard :procedure="procedure" :finished-title="t('procedure.installedTitle')" :finished-text="finishedText">
    <template #finished-actions>
      <UiButton v-if="next" variant="primary" icon="shield" :loading="planning" @click="protectNext">
        {{ t("procedure.next") }}
      </UiButton>
      <UiButton
        v-else-if="then"
        variant="primary"
        icon="shield"
        :to="then === 'manual' ? { name: 'protect-manual' } : { name: 'protect', params: { ref: then } }"
      >
        {{ t("procedure.next") }}
      </UiButton>
      <UiButton :variant="then ? 'ghost' : 'secondary'" :to="{ name: 'databases' }">{{
        t("procedure.toDatabases")
      }}</UiButton>
    </template>
  </ProcedureCard>
</template>
