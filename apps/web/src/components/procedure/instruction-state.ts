// The step of manual mode a procedure waits for the person to apply on the platform (docs/adr/0027), shared by the two
// places of the page that show it: its values and files under the step, in the steps, and its instruction and report
// in the card beside them. Its secrets are shown on request only, after a confirmation, and forgotten once the step is
// reported.
import { computed, type ComputedRef, inject, type InjectionKey, provide, type Ref, ref } from "vue";

import { api, type ProcedureView, type ShownRequest } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import type { ProcedurePage } from "./context.js";

/** The step to apply by hand, as the server shows it. */
export type Applying = Extract<ShownRequest, { readonly kind: "apply" }>;

export interface Instruction {
  readonly applying: ComputedRef<Applying | undefined>;
  /** The instruction in the platform's own words, whole, and in a few words for the title of its card. */
  readonly text: ComputedRef<string>;
  readonly title: ComputedRef<string>;
  readonly hasSecrets: ComputedRef<boolean>;
  readonly revealed: Ref<Record<string, string>>;
  readonly valueLabel: (name: string) => string;
  readonly secretOfValue: (name: string) => string | undefined;
  readonly secretOfFile: (index: number) => string | undefined;
  readonly reveal: (path: { value: string } | { file: number }) => Promise<void>;
  readonly forget: () => void;
}

/**
 * The words of each platform, by its name: an instruction of manual mode is named `<platform>.<step>`, and is shown in
 * the platform's own terms, as some of its values are. The other words of the screen stay neutral.
 */
const PLATFORM_WORDS: Record<
  string,
  {
    instructions: Record<string, MessageKey>;
    titles: Record<string, MessageKey>;
    values: Record<string, MessageKey>;
  }
> = {
  dokploy: {
    titles: {
      "configure-database": "platform.dokploy.configureDatabaseTitle",
      "restart-database": "platform.dokploy.restartDatabaseTitle",
      "create-database": "platform.dokploy.createDatabaseTitle",
      "start-database": "platform.dokploy.startDatabaseTitle",
      "run-job": "platform.dokploy.runJobTitle",
      "run-job-with-data-volume": "platform.dokploy.runJobWithDataVolumeTitle",
      "delete-job": "platform.dokploy.deleteJobTitle",
      "deploy-agent": "platform.dokploy.deployAgentTitle",
      "replace-agent": "platform.dokploy.replaceAgentTitle",
      "delete-agent": "platform.dokploy.deleteAgentTitle",
      "delete-database": "platform.dokploy.deleteDatabaseTitle",
      "stop-database": "platform.dokploy.stopDatabaseTitle",
    },
    instructions: {
      "configure-database": "platform.dokploy.configureDatabase",
      "restart-database": "platform.dokploy.restartDatabase",
      "create-database": "platform.dokploy.createDatabase",
      "start-database": "platform.dokploy.startDatabase",
      "run-job": "platform.dokploy.runJob",
      "run-job-with-data-volume": "platform.dokploy.runJobWithDataVolume",
      "delete-job": "platform.dokploy.deleteJob",
      "deploy-agent": "platform.dokploy.deployAgent",
      "replace-agent": "platform.dokploy.replaceAgent",
      "delete-agent": "platform.dokploy.deleteAgent",
      "delete-database": "platform.dokploy.deleteDatabase",
      "stop-database": "platform.dokploy.stopDatabase",
    },
    values: {
      appName: "platform.dokploy.valueAppName",
      volumeHelper: "platform.dokploy.valueVolumeHelper",
    },
  },
};

/** The values every platform shares, in neutral words. */
const VALUES: Record<string, MessageKey> = {
  name: "instruction.valueName",
  description: "instruction.valueDescription",
  server: "instruction.valueServer",
  environment: "instruction.valueEnvironment",
  nextTo: "instruction.valueNextTo",
  database: "instruction.valueDatabase",
  presence: "instruction.valuePresence",
  arguments: "instruction.valueArguments",
  command: "instruction.valueCommand",
  deleteVolumes: "instruction.valueDeleteVolumes",
  like: "instruction.valueLike",
  dockerImage: "instruction.valueDockerImage",
};

const KEY: InjectionKey<Instruction> = Symbol("procedure-instruction");

/** Creates the state of the step to apply by hand, for the page of `procedure`, and provides it to its parts. */
export function provideInstruction(page: Pick<ProcedurePage, "id" | "procedure" | "error">): Instruction {
  const { t } = useTexts();
  const { id, procedure, error } = page;
  /**
   * The secrets of the instruction shown on request, by their step and place, until the step is reported: a value of
   * the same name in another step is never shown for it.
   */
  const revealed = ref<Record<string, string>>({});

  const applying = computed(() => {
    const shown: ProcedureView | undefined = procedure.value;
    const pending = shown?.pending;
    return shown?.state === "awaiting-person" && pending?.kind === "apply" ? pending : undefined;
  });
  /** The words of the platform of the instruction shown, named by its message. */
  const platformWords = computed(() => {
    const message = applying.value?.message ?? "";
    const dot = message.indexOf(".");
    return dot < 0 ? undefined : { words: PLATFORM_WORDS[message.slice(0, dot)], step: message.slice(dot + 1) };
  });
  const text = computed(() => {
    const shown = platformWords.value;
    const key = shown?.words?.instructions[shown.step];
    return key === undefined ? (applying.value?.message ?? "") : t(key);
  });
  const title = computed(() => {
    const shown = platformWords.value;
    const key = shown?.words?.titles[shown.step];
    return key === undefined ? t("instruction.title") : t(key);
  });
  const hasSecrets = computed(
    () =>
      applying.value !== undefined &&
      [...applying.value.values, ...applying.value.files].some((entry) => entry.secret === true),
  );

  /** The label of a value of an instruction: a word of the interface, or the name of a setting as it is. */
  function valueLabel(name: string): string {
    const key = platformWords.value?.words?.values[name] ?? VALUES[name];
    return key === undefined ? name : t(key);
  }
  function secretOfValue(name: string): string | undefined {
    return revealed.value[`${applying.value?.step ?? ""}:value:${name}`];
  }
  function secretOfFile(index: number): string | undefined {
    return revealed.value[`${applying.value?.step ?? ""}:file:${String(index)}`];
  }
  function forget(): void {
    revealed.value = {};
  }
  async function reveal(path: { value: string } | { file: number }): Promise<void> {
    error.value = undefined;
    // The step whose secret is asked for, as it is when asked: the answer belongs to it.
    const step = applying.value?.step ?? "";
    try {
      const { value } = await api.procedureSecret(id.value, path, await confirmation("secretShown"));
      const place = "value" in path ? `${step}:value:${path.value}` : `${step}:file:${String(path.file)}`;
      revealed.value = { ...revealed.value, [place]: value };
    } catch (failure) {
      error.value = errorCode(failure);
    }
  }

  const instruction: Instruction = {
    applying,
    text,
    title,
    hasSecrets,
    revealed,
    valueLabel,
    secretOfValue,
    secretOfFile,
    reveal,
    forget,
  };
  provide(KEY, instruction);
  return instruction;
}

/** The state of the step to apply by hand of the page this part belongs to. */
export function useInstruction(): Instruction {
  const instruction = inject(KEY);
  if (instruction === undefined) {
    throw new Error("A part of a procedure's page is shown outside of it.");
  }
  return instruction;
}
