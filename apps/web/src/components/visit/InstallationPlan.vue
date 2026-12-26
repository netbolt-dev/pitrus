<script setup lang="ts">
// The plan of the installation (docs/adr/0057): its six parts and what goes from one to the other, with those in place,
// the one being set up, and those to come. Every page of the first visit shows it beside its form. `detailed`: before
// the visit starts, larger, with what each part does. The arrows repeat with a shape what the texts say: assistive
// technologies skip them. On a narrow place, the parts follow the way of the data, one under the other.
import { computed } from "vue";

import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import { type IconName, UiIcon } from "../../kit/index.js";
import { platformName } from "../../session.js";

const props = withDefaults(
  defineProps<{
    /** The step being done, from 1 to 5; 6 once the visit is over. */
    current?: number;
    detailed?: boolean;
    /** The optional step was passed: its part stays to do. */
    alertsLeft?: boolean;
  }>(),
  { current: 0 },
);
const { t } = useTexts();

interface Part {
  readonly name: "you" | "pitrus" | "databases" | "alerts" | "rescue" | "storage";
  readonly label: MessageKey;
  readonly text: MessageKey;
  readonly icon: IconName;
  /** The step that sets it up; none for Pitrus, which is there already. */
  readonly step?: number;
}
const PARTS: readonly Part[] = [
  { name: "you", label: "visit.plan.you", text: "visit.plan.youText", icon: "user", step: 1 },
  { name: "pitrus", label: "app.name", text: "visit.plan.pitrusText", icon: "restore" },
  { name: "databases", label: "visit.plan.databases", text: "visit.plan.databasesText", icon: "database", step: 3 },
  { name: "storage", label: "visit.steps.storage", text: "visit.plan.storageText", icon: "lock", step: 2 },
  { name: "rescue", label: "visit.steps.rescueFile", text: "visit.plan.rescueFileText", icon: "file", step: 4 },
  { name: "alerts", label: "visit.steps.alerts", text: "visit.plan.alertsText", icon: "bell", step: 5 },
];
const ARROWS = [
  { name: "signs", words: "visit.plan.signsIn" },
  { name: "acts", words: "visit.plan.acts" },
  { name: "stores", words: "visit.plan.stores" },
  { name: "opens", words: "visit.plan.opens" },
  { name: "warns", words: "visit.plan.warns" },
] as const satisfies readonly { name: string; words: MessageKey }[];

type PartState = "done" | "here" | "todo";

function stateOf({ name, step }: Part): PartState {
  if (step === undefined || (step < props.current && !(name === "alerts" && props.alertsLeft))) return "done";
  return step === props.current ? "here" : "todo";
}

const parts = computed(() =>
  PARTS.map((part) => {
    const state = stateOf(part);
    const says = {
      done: () => t("visit.plan.inPlace"),
      here: () => t("visit.plan.here"),
      todo: () => (props.current > 5 ? t("visit.optional") : t("visit.plan.step", { step: part.step ?? 0 })),
    };
    return {
      ...part,
      look: props.detailed ? (part.name === "pitrus" ? "here" : "plain") : state,
      label: t(part.label, { platform: platformName.value }),
      text: props.detailed ? t(part.text) : says[state](),
    };
  }),
);
</script>

<template>
  <div :class="['plan-place', { 'plan-place--detailed': detailed }]">
    <ul class="plan" :aria-label="t('visit.plan.label')">
      <li
        v-for="part in parts"
        :key="part.name"
        :class="['plan__part', `plan__part--${part.look}`]"
        :style="{ gridArea: part.name }"
        :data-part="part.name"
        :data-state="part.look"
      >
        <UiIcon v-if="detailed" :name="part.icon" :size="22" class="plan__icon" />
        <span class="plan__words">
          <span class="plan__label">{{ part.label }}</span>
          <span class="plan__text">{{ part.text }}</span>
        </span>
      </li>
      <li
        v-for="arrow in ARROWS"
        :key="arrow.name"
        :class="['plan__arrow', `plan__arrow--${arrow.name}`]"
        aria-hidden="true"
      >
        <span v-if="detailed" class="plan__says">{{ t(arrow.words) }}</span>
        <span class="plan__line" />
      </li>
    </ul>
  </div>
</template>

<style scoped>
.plan-place {
  container-type: inline-size;
}

.plan {
  --right: polygon(
    0 4px,
    calc(100% - 7px) 4px,
    calc(100% - 7px) 0,
    100% 5px,
    calc(100% - 7px) 10px,
    calc(100% - 7px) 6px,
    0 6px
  );
  --left: polygon(100% 4px, 7px 4px, 7px 0, 0 5px, 7px 10px, 7px 6px, 100% 6px);
  --down: polygon(
    4px 0,
    4px calc(100% - 7px),
    0 calc(100% - 7px),
    5px 100%,
    10px calc(100% - 7px),
    6px calc(100% - 7px),
    6px 0
  );
  --up: polygon(4px 100%, 4px 7px, 0 7px, 5px 0, 10px 7px, 6px 7px, 6px 100%);

  display: grid;
  grid-template:
    "you signs pitrus acts databases" minmax(80px, auto)
    "warns . . . stores" 64px
    "alerts . rescue opens storage" minmax(80px, auto) / minmax(0, 1fr) 32px minmax(0, 1fr) 32px minmax(0, 1fr);
  margin: 0;
  padding: 0;
  list-style: none;
}

.plan__part {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface);
  text-align: center;
}

.plan__part--done {
  border-color: var(--text);
}

.plan__part--here {
  border: 2px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, var(--surface));
}

.plan__part--todo {
  border: 1px dashed var(--subtle);
  background: var(--raised);
}

.plan__words {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  overflow-wrap: break-word;
}

.plan__label {
  font-size: 13px;
  line-height: 17px;
  font-weight: 600;
}

.plan__part--todo .plan__label {
  color: var(--muted);
}

.plan__text {
  font-size: 12px;
  line-height: 16px;
  color: var(--muted);
}

.plan__part--done .plan__text {
  color: var(--ok);
}

.plan__part--here .plan__text {
  color: var(--accent-text);
}

.plan__arrow {
  display: flex;
  align-items: center;
  justify-content: center;
}

.plan__line {
  flex: none;
  background: var(--subtle);
}

.plan__arrow--signs,
.plan__arrow--acts,
.plan__arrow--opens {
  flex-direction: column;
  gap: 6px;
  padding: 0 4px;
}

.plan__arrow--signs .plan__line,
.plan__arrow--acts .plan__line,
.plan__arrow--opens .plan__line {
  width: 100%;
  height: 10px;
  clip-path: var(--right);
}

.plan__arrow--warns,
.plan__arrow--stores {
  gap: 10px;
  padding: 5px 0;
}

.plan__arrow--warns .plan__line,
.plan__arrow--stores .plan__line {
  width: 10px;
  height: 100%;
  clip-path: var(--down);
}

.plan__arrow--warns .plan__line {
  clip-path: var(--up);
}

.plan__arrow--signs {
  grid-area: signs;
}

.plan__arrow--acts {
  grid-area: acts;
}

.plan__arrow--stores {
  grid-area: stores;
}

.plan__arrow--opens {
  grid-area: opens;
}

.plan__arrow--warns {
  grid-area: warns;
}

/* Before the visit: what each part does, and what each arrow says. */
.plan-place--detailed .plan {
  grid-template:
    "you signs pitrus acts databases" minmax(104px, auto)
    "warns . . . stores" 88px
    "alerts . rescue opens storage" minmax(104px, auto) / minmax(0, 1fr) 132px minmax(0, 1fr) 132px minmax(0, 1fr);
}

.plan-place--detailed .plan__part {
  justify-content: flex-start;
  gap: 14px;
  padding: 14px 18px;
  border-radius: 10px;
  text-align: left;
}

.plan-place--detailed .plan__label {
  font-size: 15px;
  line-height: 22px;
}

.plan-place--detailed .plan__text {
  font-size: 13px;
  line-height: 20px;
  color: var(--muted);
}

.plan__icon {
  flex: none;
  color: var(--accent-text);
}

.plan-place--detailed .plan__arrow {
  padding: 6px 14px;
}

.plan__says {
  font-size: 12px;
  line-height: 16px;
  text-align: center;
  color: var(--muted);
}

/* On a narrow place, the way of the data from top to bottom. */
@container (width <= 380px) {
  .plan {
    grid-template:
      "you warns alerts" minmax(68px, auto)
      "signs . ." 32px
      "pitrus . ." minmax(68px, auto)
      "acts . ." 32px
      "databases . ." minmax(68px, auto)
      "stores . ." 32px
      "storage opens rescue" minmax(68px, auto) / minmax(0, 1fr) 40px minmax(0, 1fr);
  }

  .plan__arrow--warns,
  .plan__arrow--opens {
    padding: 0 4px;
  }

  .plan__arrow--warns .plan__line,
  .plan__arrow--opens .plan__line {
    width: 100%;
    height: 10px;
    clip-path: var(--left);
  }

  .plan__arrow--signs,
  .plan__arrow--acts,
  .plan__arrow--stores {
    flex-direction: row;
    padding: 4px 0;
  }

  .plan__arrow--signs .plan__line,
  .plan__arrow--acts .plan__line,
  .plan__arrow--stores .plan__line {
    width: 10px;
    height: 100%;
    clip-path: var(--down);
  }
}

@container (width <= 860px) {
  .plan-place--detailed .plan {
    grid-template:
      "you" auto
      "signs" 44px
      "pitrus" auto
      "acts" 44px
      "databases" auto
      "stores" 44px
      "storage" auto
      "opens" 44px
      "rescue" auto / minmax(0, 1fr);
  }

  /* The optional part is said in the list of the steps, under the plan. */
  .plan-place--detailed .plan__part[data-part="alerts"],
  .plan-place--detailed .plan__arrow--warns {
    display: none;
  }

  .plan-place--detailed .plan__arrow {
    flex-direction: row;
    gap: 10px;
    padding: 5px 0;
  }

  .plan-place--detailed .plan__line {
    width: 10px;
    height: 100%;
    clip-path: var(--down);
  }

  .plan-place--detailed .plan__arrow--opens .plan__line {
    clip-path: var(--up);
  }
}
</style>
