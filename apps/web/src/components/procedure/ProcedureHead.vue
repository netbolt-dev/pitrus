<script setup lang="ts">
// The head of a procedure's page (docs/adr/0027), the same for every kind of procedure: the way back to the databases,
// or to the agents, its kind above what it is about (the agent's server, the database, the restore's minute, the
// restored database a switchover moves to), who started it and when, where it runs, and its state. Its steps and what
// the person does next are the page's, below it.
import { computed } from "vue";

import type { ProcedureView } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import {
  formatDuration,
  type Tone,
  UiRelativeTime,
  UiStatus,
  UiSubjectHeader,
  UiText,
  useNarrow,
} from "../../kit/index.js";
import { placeText } from "../../place.js";
import { copyBackRefusals } from "../../switchover.js";
import { useTrail } from "../../trail.js";
import { shortMinute } from "./time.js";
import { KINDS, stateOf } from "./words.js";

const props = defineProps<{ procedure: ProcedureView }>();
const { t, locale, server } = useTexts();

/** The database the procedure is about, by its name now: the original of a copy. */
const database = computed(() => props.procedure.subject.database ?? props.procedure.restored?.databaseName ?? "");
/** The restored database a discard or a switchover acts on. */
const copyName = computed(() => props.procedure.restored?.name ?? "");
/** The minute a restored database was restored to, in the time of this device. */
const target = computed(() => {
  const restored = props.procedure.restored;
  return restored === null ? "" : shortMinute(restored.target, { t, locale: locale.value });
});

const kind = computed(() => t(KINDS[props.procedure.kind]));
/** The title in words alone, which assistive technologies read of the heading when it has a name set apart. */
const title = computed(() => {
  switch (props.procedure.kind) {
    case "install-agent":
    case "update-agent":
      return t("procedure.titleAgent", { server: server(props.procedure.subject.server) });
    case "restore":
      return t("procedure.titleRestore", { database: database.value, target: target.value });
    case "discard":
      return t("procedure.titleDiscard", { name: copyName.value });
    case "copy-back-check":
    case "copy-back":
      return t("procedure.titleCopyBack", { name: copyName.value, database: database.value });
    case "repoint":
      return t("procedure.titleRepoint", { name: copyName.value });
    default:
      return database.value === "" ? kind.value : database.value;
  }
});
/** The title as the page shows it, with a name set apart, and the text that holds it. */
const shownTitle = computed<{ text: MessageKey; values: Record<string, string> } | undefined>(() => {
  switch (props.procedure.kind) {
    case "restore":
      return { text: "procedure.titleRestore", values: { target: target.value } };
    case "discard":
      return { text: "procedure.titleDiscard", values: {} };
    case "copy-back-check":
    case "copy-back":
      return { text: "procedure.titleCopyBack", values: { database: database.value } };
    case "repoint":
      return { text: "procedure.titleRepoint", values: {} };
    default:
      return undefined;
  }
});

/** The way back: to the agents, for the update of one, else to the databases. */
const back = computed(() =>
  props.procedure.kind === "update-agent"
    ? { label: t("nav.agents"), to: { name: "agents" } }
    : { label: t("nav.databases"), to: { name: "databases" } },
);

const phone = useNarrow();
/** How long a finished procedure took, from its start to its end: on a phone, in place of who started it. */
const took = computed(() => {
  const shown = props.procedure;
  if (!phone.value || shown.state !== "finished" || shown.finishedAt === null) return undefined;
  return formatDuration(Date.parse(shown.finishedAt) - Date.parse(shown.createdAt), locale.value);
});

/** Where the page sits below the databases: a restore, a copy back, a repoint by what they act on; a gesture else. */
const trail = computed(() => {
  switch (props.procedure.kind) {
    case "restore":
      return t("procedure.trailRestore", { database: database.value });
    case "copy-back-check":
    case "copy-back":
      return t("procedure.trailCopyBack", { database: database.value });
    case "repoint":
      return t("procedure.trailRepoint");
    case "discard":
      return t("procedure.trailDiscard");
    default:
      return t("procedure.trailGesture");
  }
});
useTrail(() => [{ label: trail.value }]);

/** The check of a copy back that found a copy back impossible says so in its state. */
const refused = computed(() => {
  const shown = props.procedure;
  const check = shown.kind === "copy-back-check" && shown.state === "finished" ? shown.detail?.check : undefined;
  return check !== undefined && copyBackRefusals(check, { t, locale: locale.value }).length > 0;
});
const stateLabel = computed(() => (refused.value ? t("procedure.stateRefused") : t(stateOf(props.procedure)[0])));
const stateTone = computed<Tone>(() => (refused.value ? "err" : stateOf(props.procedure)[1]));

/** Where the database is on the platform, which tells it from another of the same name (docs/adr/0055). */
const place = computed(() => placeText(props.procedure.subject));
/** Where it runs, for a restore: the server of the original, next to which the copy runs; a switchover's minute. */
const where = computed(() => {
  const shown = props.procedure;
  if (shown.kind === "restore") return t("procedure.metaServer", { server: server(shown.subject.server) });
  if (["discard", "copy-back-check", "copy-back", "repoint"].includes(shown.kind) && target.value !== "") {
    return t("procedure.metaTarget", { target: target.value });
  }
  return "";
});
</script>

<template>
  <UiSubjectHeader :kind="kind" :title="title" :back="back">
    <template v-if="shownTitle" #title>
      <UiText
        :text="shownTitle.text"
        :values="shownTitle.values"
        :class="{ 'procedure-title--restore': procedure.kind === 'restore' }"
      >
        <template #database
          ><strong class="procedure-title__subject">{{ database }}</strong></template
        >
        <template #name
          ><span class="mono">{{ copyName }}</span></template
        >
      </UiText>
    </template>
    <template #meta>
      <UiText v-if="took && procedure.finishedAt" text="procedure.finishedIn" :values="{ duration: took }">
        <template #time><UiRelativeTime :time="procedure.finishedAt" /></template>
      </UiText>
      <UiText v-else :text="procedure.createdBy ? 'procedure.startedBy' : 'procedure.startedAt'">
        <template #time><UiRelativeTime :time="procedure.createdAt" /></template>
        <template #name>{{ procedure.createdBy?.name }}</template>
      </UiText>
      <span v-if="place" class="procedure-where" data-testid="place">{{ place }}</span>
      <span v-if="where" class="procedure-where">{{ where }}</span>
    </template>
    <template #state>
      <UiStatus :tone="stateTone" pill data-testid="procedure-state">{{ stateLabel }}</UiStatus>
    </template>
  </UiSubjectHeader>
</template>

<style scoped>
.procedure-title--restore {
  font-weight: 400;
  color: var(--muted);
}

.procedure-title__subject {
  font-weight: 600;
  color: var(--text);
}

.procedure-where::before {
  content: " \00B7  ";
}
</style>
