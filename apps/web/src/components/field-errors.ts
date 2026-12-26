// The error of a form under the field it speaks of: a refusal of the server names what it refused, by its code or by
// the field of the request. What names no field of the form stays for the foot of the form (ErrorMessage.vue).
import { computed, type ComputedRef, type Ref } from "vue";

import { type ErrorCode, refusedField } from "../api.js";
import { useTexts } from "../i18n/index.js";

/** The field each code speaks of, by the field's name in the request. */
export type FieldCodes = Readonly<Partial<Record<ErrorCode, string>>>;

export interface FieldErrors {
  /** The message to show under a field, if the error is that field's. */
  readonly under: (field: string) => string | undefined;
  /** The name of the field the error speaks of. */
  readonly field: ComputedRef<string | undefined>;
  /** The error, when it is no field's. */
  readonly general: ComputedRef<ErrorCode | undefined>;
}

export function useFieldErrors(
  error: Ref<ErrorCode | undefined>,
  codes: FieldCodes,
  /** The label of each field, by its name in the request. */
  labels: () => Readonly<Record<string, string>>,
): FieldErrors {
  const { t } = useTexts();
  const field = computed(() => {
    if (error.value === undefined) return undefined;
    const named = error.value === "invalid_request" ? refusedField.value : codes[error.value];
    return named !== undefined && named in labels() ? named : undefined;
  });
  return {
    field,
    general: computed(() => (field.value === undefined ? error.value : undefined)),
    under: (name) => {
      const label = labels()[name];
      if (error.value === undefined || field.value !== name || label === undefined) return undefined;
      return error.value === "invalid_request"
        ? t("errors.invalidField", { field: label })
        : t(`errors.${error.value}`);
    },
  };
}
