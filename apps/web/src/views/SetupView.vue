<script setup lang="ts">
// Before the first account (docs/adr/0057): what Pitrus is about to set up, drawn whole, then the five steps, whether
// each has to be done, what it is for and what happens without it, and what to have at hand. A reinstallation goes to
// the restore of Pitrus instead.
import { computed } from "vue";

import InstallationPlan from "../components/visit/InstallationPlan.vue";
import SetupTokenMissing from "../components/visit/SetupTokenMissing.vue";
import StepKind from "../components/visit/StepKind.vue";
import { useTexts } from "../i18n/index.js";
import { type TableColumn, UiButton, UiIcon, UiTable, UiText, useNarrow } from "../kit/index.js";
import { platformName } from "../session.js";

const { t } = useTexts();
const narrow = useNarrow();

interface VisitRow {
  readonly key: string;
  readonly name: string;
  readonly purpose: string;
  readonly without: string;
  readonly optional: boolean;
}
const rows = computed<VisitRow[]>(() => [
  {
    key: "account",
    name: `1. ${t("visit.steps.account")}`,
    purpose: t("visit.welcome.accountPurpose"),
    without: t("visit.welcome.accountWithout"),
    optional: false,
  },
  {
    key: "storage",
    name: `2. ${t("visit.steps.storage")}`,
    purpose: t("visit.welcome.storagePurpose"),
    without: t("visit.welcome.storageWithout"),
    optional: false,
  },
  {
    key: "platform",
    name: `3. ${platformName.value}`,
    purpose: t("visit.welcome.platformPurpose"),
    without: t("visit.welcome.platformWithout"),
    optional: false,
  },
  {
    key: "rescue-file",
    name: `4. ${t("visit.steps.rescueFile")}`,
    purpose: t("visit.welcome.rescueFilePurpose"),
    without: t("visit.welcome.rescueFileWithout"),
    optional: false,
  },
  {
    key: "alerts",
    name: `5. ${t("visit.steps.alerts")}`,
    purpose: t("visit.welcome.alertsPurpose"),
    without: t("visit.welcome.alertsWithout"),
    optional: true,
  },
]);
const columns = computed<TableColumn[]>(() => [
  { key: "name", label: t("visit.welcome.step") },
  { key: "kind", label: t("visit.welcome.needed") },
  { key: "purpose", label: t("visit.welcome.purpose") },
  { key: "without", label: t("visit.welcome.without") },
]);
/** The variable of the service that holds the setup token: a name, the same in every language. */
const TOKEN_VARIABLE = "PITRUS_SETUP_TOKEN";
</script>

<template>
  <section class="welcome" aria-labelledby="setup-title">
    <header class="welcome__head">
      <h1 id="setup-title" class="welcome__title">{{ t("visit.welcome.title") }}</h1>
      <p class="welcome__lead">{{ t("visit.welcome.lead") }}</p>
    </header>
    <SetupTokenMissing />
    <InstallationPlan detailed />
    <p class="welcome__safe">
      <UiIcon name="lock" :size="20" class="welcome__safe-icon" />
      <span
        ><strong>{{ t("visit.welcome.encrypted") }}</strong> {{ t("visit.welcome.encryptedText") }}</span
      >
    </p>
    <div class="stack">
      <h2 class="welcome__subtitle">{{ t("visit.welcome.stepsTitle") }}</h2>
      <ul v-if="narrow" class="welcome__steps">
        <li v-for="row in rows" :key="row.key" class="welcome__step">
          <span class="welcome__step-name">{{ row.name }} <StepKind :optional="row.optional" /></span>
          <span class="muted">{{ row.purpose }}</span>
        </li>
      </ul>
      <UiTable
        v-else
        :caption="t('visit.welcome.stepsTitle')"
        :columns="columns"
        :rows="rows"
        :row-key="(row) => row.key"
      >
        <template #cell-name="{ row }"
          ><strong>{{ row.name }}</strong></template
        >
        <template #cell-kind="{ row }"><StepKind :optional="row.optional" /></template>
      </UiTable>
    </div>
    <UiText tag="p" text="visit.welcome.ready" :values="{ platform: platformName }" class="muted">
      <template #variable
        ><code class="mono">{{ TOKEN_VARIABLE }}</code></template
      >
    </UiText>
    <div class="actions">
      <UiButton variant="primary" :to="{ name: 'setup-account' }">{{ t("visit.welcome.start") }}</UiButton>
      <UiButton variant="ghost" :to="{ name: 'restore' }" data-testid="restore-link">
        {{ t("visit.welcome.restore") }}
      </UiButton>
    </div>
  </section>
</template>

<style scoped>
.welcome {
  display: flex;
  flex-direction: column;
  gap: 36px;
}

.welcome__head {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.welcome__title {
  font-size: 38px;
  line-height: 44px;
  letter-spacing: -0.025em;
  text-wrap: balance;
}

.welcome__lead {
  max-width: 760px;
  font-size: 17px;
  line-height: 27px;
  color: var(--muted);
  text-wrap: pretty;
}

.welcome__safe {
  display: flex;
  gap: 12px;
  max-width: 860px;
  font-size: 15px;
  line-height: 24px;
}

.welcome__safe-icon {
  flex: none;
  margin-top: 2px;
  color: var(--ok);
}

.welcome__subtitle {
  font-size: 22px;
  line-height: 30px;
  letter-spacing: -0.01em;
}

.welcome__steps {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.welcome__step {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
}

.welcome__step-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 10px;
  font-weight: 600;
}

@media (width <= 760px) {
  .welcome {
    gap: 28px;
  }

  .welcome__title {
    font-size: 28px;
    line-height: 34px;
  }

  .welcome__lead {
    font-size: 16px;
    line-height: 25px;
  }
}
</style>
