<script setup lang="ts">
// The end of the first visit (docs/adr/0057): everything is in place, the first database is one gesture away, and what
// makes the installation safer can wait.
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";

import StepKind from "../components/visit/StepKind.vue";
import VisitPage from "../components/visit/VisitPage.vue";
import { useTexts } from "../i18n/index.js";
import type { MessageKey } from "../i18n/messages.js";
import { type IconName, UiButton, UiIcon } from "../kit/index.js";
import { state } from "../session.js";

const { t } = useTexts();
const NEXT: readonly { title: MessageKey; text: MessageKey; icon: IconName; to: RouteLocationRaw }[] = [
  {
    title: "visit.done.secondWay",
    text: "visit.done.secondWayText",
    icon: "key",
    to: { name: "security" },
  },
  {
    title: "visit.done.administrator",
    text: "visit.done.administratorText",
    icon: "users",
    to: { name: "administrators" },
  },
  { title: "visit.done.watch", text: "visit.done.watchText", icon: "pulse", to: { name: "agents" } },
];
const facts = computed(() => [
  { title: t("visit.done.daily"), text: t("visit.done.dailyText") },
  { title: t("visit.done.rainy"), text: t("visit.done.rainyText") },
]);
</script>

<template>
  <VisitPage
    :current="6"
    :title="t('visit.done.title')"
    :lead="t('visit.done.lead')"
    :facts="facts"
    :alerts-left="state.installation?.inPlace.alertChannel === false"
  >
    <div class="actions">
      <UiButton variant="primary" icon="shield" :to="{ name: 'databases' }">{{ t("visit.done.protect") }}</UiButton>
    </div>
    <div>
      <h2 class="next__title">{{ t("visit.done.further") }}</h2>
      <ul class="next">
        <li v-for="item in NEXT" :key="item.title" class="next__item">
          <UiIcon :name="item.icon" :size="20" class="next__icon" />
          <div class="next__words">
            <h3 class="next__name">{{ t(item.title) }} <StepKind optional /></h3>
            <p class="muted">{{ t(item.text) }}</p>
          </div>
          <RouterLink :to="item.to" :aria-label="t('visit.done.addNamed', { what: t(item.title) })">
            {{ t("visit.done.add") }}
          </RouterLink>
        </li>
      </ul>
    </div>
  </VisitPage>
</template>

<style scoped>
.next {
  margin: 0;
  padding: 0;
  list-style: none;
}

.next__title {
  font-size: 18px;
  line-height: 26px;
}

.next__item {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px 0;
  border-bottom: 1px solid var(--line);
}

.next__icon {
  flex: none;
  margin-top: 2px;
  color: var(--accent-text);
}

.next__words {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.next__name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-size: 15px;
  line-height: 24px;
}
</style>
