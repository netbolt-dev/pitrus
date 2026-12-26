import { computed, type ComputedRef } from "vue";

import { useTexts } from "../i18n/index.js";
import type { JourneyStep } from "../kit/index.js";

/** The three pages of getting back in (docs/adr/0057), as the head of each names them. */
export function useRecoverJourney(): ComputedRef<{ readonly label: string; readonly steps: JourneyStep[] }> {
  const { t } = useTexts();
  return computed(() => ({
    label: t("recover.label"),
    steps: [t("recover.stepFile"), t("recover.stepWay"), t("recover.stepDone")].map((label) => ({ label })),
  }));
}
