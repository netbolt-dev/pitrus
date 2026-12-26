<script setup lang="ts">
// A page of the first visit (docs/adr/0057): the steps above, whether this one has to be done, its title and what it
// asks; beside it, the plan of the installation with the part this step adds, then the answers to the questions a step
// raises: what for, when, and what if not. An invited administrator (`guest`) has two steps of their own, and no plan:
// the installation is made. `journey` is for a way through of its own, such as getting back in: its steps, and no plan
// either. On a phone, the plan comes before the form, and the answers after it.
import { computed, nextTick, onMounted, useId, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";

import { useTexts } from "../../i18n/index.js";
import { type JourneyStep, UiJourney, useNarrow } from "../../kit/index.js";
import { platformName } from "../../session.js";
import InstallationPlan from "./InstallationPlan.vue";
import StepKind from "./StepKind.vue";

const props = defineProps<{
  /** The step, from 1; past the last one, the visit is over. */
  current: number;
  title: string;
  lead: string;
  /** What the side says: what the step is for, when it is used, what happens without it. */
  facts: readonly { readonly title: string; readonly text: string }[];
  kind?: "mandatory" | "optional" | undefined;
  guest?: boolean;
  alertsLeft?: boolean;
  /** What the side is about, when it does not say why the step is there: its title. */
  aside?: string;
  journey?: { readonly label: string; readonly steps: JourneyStep[] } | undefined;
}>();
const { t, locale } = useTexts();
const router = useRouter();
const narrow = useNarrow();
const id = useId();
const heading = useTemplateRef<HTMLHeadingElement>("heading");

const plan = computed(() => !props.guest && props.journey === undefined);
const label = computed(() => props.journey?.label ?? (props.guest ? t("visit.guestLabel") : t("visit.label")));
const steps = computed<JourneyStep[]>(() => {
  if (props.journey !== undefined) return props.journey.steps;
  const mandatory = t("visit.mandatory");
  if (props.guest) {
    return [t("visit.steps.account"), t("visit.steps.recoveryCodes")].map((label) => ({ label, note: mandatory }));
  }
  return [
    ...[t("visit.steps.account"), t("visit.steps.storage"), platformName.value, t("visit.steps.rescueFile")].map(
      (label) => ({ label, note: mandatory }),
    ),
    { label: t("visit.steps.alerts"), note: t("visit.optional") },
  ];
});

/** A page of the visit reached from another starts at its top, and says its title to assistive technologies. */
function start(): void {
  window.scrollTo(0, 0);
  heading.value?.focus({ preventScroll: true });
}
onMounted(() => {
  if (router.options.history.state.back !== null) start();
});
watch([() => props.title, locale], async ([, language], [, before]) => {
  // Another language changes the words of the page, not the page.
  if (language !== before) return;
  await nextTick();
  start();
});
</script>

<template>
  <section class="visit" :aria-labelledby="id">
    <UiJourney :label="label" :steps="steps" :current="current - 1" />
    <div class="visit__columns">
      <div class="visit__main">
        <header class="visit__head">
          <StepKind v-if="kind" :optional="kind === 'optional'" />
          <h1 :id="id" ref="heading" class="visit__title" tabindex="-1">{{ title }}</h1>
          <p class="visit__lead">{{ lead }}</p>
        </header>
        <div v-if="narrow && plan" class="visit__where">
          <h2 class="visit__fact-title">{{ t("visit.where") }}</h2>
          <InstallationPlan :current="current" :alerts-left="alertsLeft" />
        </div>
        <slot />
      </div>
      <aside class="visit__aside" :aria-label="aside ?? t('visit.why')">
        <h2 v-if="aside" class="visit__aside-title">{{ aside }}</h2>
        <InstallationPlan v-if="!narrow && plan" :current="current" :alerts-left="alertsLeft" class="visit__plan" />
        <div v-for="fact in facts" :key="fact.title" class="visit__fact">
          <component :is="aside ? 'h3' : 'h2'" class="visit__fact-title">{{ fact.title }}</component>
          <p>{{ fact.text }}</p>
        </div>
        <slot name="aside" />
      </aside>
    </div>
  </section>
</template>

<style scoped>
.visit {
  display: flex;
  flex-direction: column;
  gap: 40px;
}

.visit__columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 456px);
  align-items: start;
  gap: 56px;
}

.visit__main {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
  max-width: 640px;
}

.visit__head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

.visit__title {
  font-size: 32px;
  line-height: 38px;
  letter-spacing: -0.02em;
  text-wrap: balance;
}

/* Focused by the page to be read, never by the person: it answers to nothing. */
.visit__title:focus {
  outline: none;
}

.visit__lead {
  max-width: 580px;
  font-size: 16px;
  line-height: 25px;
  color: var(--muted);
  text-wrap: pretty;
}

.visit__aside {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 24px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}

.visit__aside-title {
  font-size: 16px;
  line-height: 24px;
}

.visit__plan {
  padding-bottom: 24px;
  border-bottom: 1px solid var(--line);
}

.visit__fact {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 14px;
  line-height: 21px;
  color: var(--muted);
  text-wrap: pretty;
}

.visit__fact-title {
  font-size: 14px;
  line-height: 20px;
  color: var(--text);
}

.visit__where {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

@media (width <= 1080px) {
  .visit__columns {
    grid-template-columns: minmax(0, 1fr);
    gap: 40px;
  }

  .visit__main {
    max-width: none;
  }
}

@media (width <= 760px) {
  .visit {
    gap: 24px;
  }

  .visit__title {
    font-size: 26px;
    line-height: 32px;
  }

  .visit__aside {
    padding: 20px 16px;
  }
}
</style>
