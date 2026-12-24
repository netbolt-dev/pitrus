<script setup lang="ts">
// The overview on a phone: the state in a few words, when the copies were checked, the failures and the protected
// databases as cards that lead to their page, the tool backups in a line. The 14 days and their detail stay on a
// computer. The failures an agent finds go to the alert channel only: the state says that none was found, never that
// all is well (docs/adr/0023).
import { computed } from "vue";

import type { Monitoring } from "../api.js";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { relativeTime, UiButton, UiIcon, UiStatus } from "../kit/index.js";
import type { ToolBackupStatus } from "../tool-backup.js";
import { type Failure, restorableNow, stateOf, type Watched } from "./overview.js";

const props = defineProps<{
  monitoring: Monitoring | undefined;
  watched: Watched[];
  failures: Failure[];
  toolBackup: ToolBackupStatus | undefined;
  busy: boolean;
}>();
const emit = defineEmits<{ check: [] }>();
const { t, locale } = useTexts();

const clock = computed(
  () => new Intl.DateTimeFormat(locale.value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
);
const dayAndTime = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
);
const ago = (iso: string) => relativeTime(new Date(iso), { locale: locale.value });

function said(value: { key: MessageKey; values?: Readonly<Record<string, string | number>> }): string {
  return t(value.key, value.values === undefined ? undefined : { ...value.values });
}

/** Where a database restores from, or where its window stops when a restore no longer reaches now. */
function reach(entry: Watched): string {
  const window = entry.database.window;
  const first = window?.[0];
  const last = window?.at(-1);
  if (first === undefined || last === undefined) return t("monitoring.windowNone");
  return restorableNow(entry)
    ? t("monitoring.phone.from", { time: dayAndTime.value.format(new Date(first.start)) })
    : t("monitoring.phone.until", { time: clock.value.format(new Date(last.end)) });
}

const toolLine = computed(() => {
  const status = props.toolBackup;
  if (status === undefined) return undefined;
  if (status.missing.length > 0)
    return { tone: "none" as const, state: t("toolBackup.none"), detail: t("toolBackup.waitsForStorage") };
  const last = status.lastSuccessAt === null ? t("toolBackup.never") : ago(status.lastSuccessAt);
  const next = status.nextAt === null ? undefined : ago(status.nextAt);
  return {
    tone: status.failingSince ? ("err" as const) : status.lastSuccessAt ? ("ok" as const) : ("none" as const),
    state: status.failingSince
      ? t("toolBackup.failingShort")
      : status.lastSuccessAt
        ? t("toolBackup.upToDate")
        : t("toolBackup.none"),
    detail: next === undefined ? t("toolBackup.phone.last", { last }) : t("toolBackup.phone.lastNext", { last, next }),
  };
});
</script>

<template>
  <div class="phone">
    <h1 class="visually-hidden">{{ t("overview.title") }}</h1>
    <div v-if="monitoring?.checkedAt" class="phone__state">
      <UiStatus :tone="failures.length > 0 ? 'err' : 'ok'">
        <span class="phone__count">
          {{
            failures.length === 0
              ? t("monitoring.phone.noneFound")
              : failures.length === 1
                ? t("monitoring.phone.failureOne")
                : t("monitoring.phone.failures", { count: failures.length })
          }}
        </span>
      </UiStatus>
    </div>
    <div class="phone__checked">
      <span class="muted">
        {{
          monitoring?.checkedAt
            ? t("monitoring.phone.checked", { time: ago(monitoring.checkedAt) })
            : t("monitoring.firstCheck")
        }}
      </span>
      <UiButton variant="accent" size="sm" icon="refresh" :loading="busy" @click="emit('check')">
        {{ t("monitoring.phone.check") }}
      </UiButton>
    </div>

    <section v-if="failures.length > 0" class="phone__section" aria-labelledby="phone-failures">
      <h2 id="phone-failures" class="phone__title">{{ t("monitoring.alertsTitle") }}</h2>
      <ul class="cards" data-testid="failures">
        <li v-for="failure in failures" :key="failure.id">
          <RouterLink :to="failure.to" class="card">
            <span :class="['ui-dot', `ui-dot--${failure.tone}`, 'card__dot']" aria-hidden="true" />
            <span class="card__words">
              <span class="card__title">{{ said(failure.title) }}</span>
              <span class="card__text">{{ said(failure.text) }}</span>
            </span>
            <UiIcon name="chevronRight" :size="16" class="subtle" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section class="phone__section" aria-labelledby="phone-databases">
      <div class="phone__head">
        <h2 id="phone-databases" class="phone__title">{{ t("monitoring.title") }}</h2>
        <span class="subtle small">{{ watched.length }}</span>
      </div>
      <p v-if="watched.length === 0" class="muted small">{{ t("monitoring.noAgent") }}</p>
      <ul v-else class="cards">
        <li
          v-for="entry in watched"
          :key="`${entry.agent.agent}/${entry.database.database}`"
          :data-database="entry.database.database"
        >
          <RouterLink :to="{ name: 'restore-database', params: { id: entry.database.database } }" class="card">
            <span class="card__words">
              <span class="card__title">{{ entry.name }}</span>
              <span v-if="entry.place" class="card__text" data-testid="place">{{ entry.place }}</span>
              <span class="card__text">{{ reach(entry) }}</span>
            </span>
            <UiStatus :tone="stateOf(entry).tone">{{ t(stateOf(entry).key) }}</UiStatus>
            <UiIcon name="chevronRight" :size="16" class="subtle" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="toolLine" class="phone__section" aria-labelledby="phone-tool">
      <h2 id="phone-tool" class="phone__title">{{ t("toolBackup.title") }}</h2>
      <div class="card card--still">
        <span :class="['ui-dot', `ui-dot--${toolLine.tone}`, 'card__dot']" aria-hidden="true" />
        <span class="card__words">
          <span class="card__title">{{ toolLine.state }}</span>
          <span class="card__text">{{ toolLine.detail }}</span>
        </span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.phone {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.phone__count {
  font-size: 24px;
  line-height: 32px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.phone__checked {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 14px;
}

.phone__section {
  margin-top: 24px;
}

.phone__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.phone__title {
  font-size: 13px;
  font-weight: 500;
  color: var(--muted);
}

.cards {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}

.card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
  color: var(--text);
  text-decoration: none;
}

.card--still {
  margin-top: 8px;
}

.card__dot {
  align-self: flex-start;
  margin-top: 7px;
}

.card__words {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.card__title {
  font-size: 15px;
  font-weight: 600;
}

.card__text {
  font-size: 13px;
  color: var(--muted);
}
</style>
