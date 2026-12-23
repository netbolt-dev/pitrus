// The state of a procedure's page (docs/adr/0027), shared by its head and its panels: the procedure as last read, the
// error of the page, whether a request is under way, and what runs it on or undoes it. The page creates it and
// provides it; each part of the page injects it. While the procedure waits for the agent, the page asks the server to
// look again every 15 seconds; while it runs, it reads its state every 2 seconds.
import { computed, type ComputedRef, inject, type InjectionKey, provide, type Ref, ref } from "vue";

import { api, type ErrorCode, type ProcedureView } from "../../api.js";
import { errorCode } from "../../passkeys.js";

export interface ProcedurePage {
  readonly id: Readonly<Ref<string>>;
  readonly procedure: Ref<ProcedureView | undefined>;
  readonly error: Ref<ErrorCode | undefined>;
  readonly busy: Ref<boolean>;
  /** Whether the person agreed to the notices of the step that carries them. */
  readonly agreed: Ref<boolean>;
  /** The step whose notices the person agreed to here: reporting it runs on with the agreement. */
  readonly agreedStep: Ref<string | undefined>;
  /** Whether the dialog of the clean-up is open. */
  readonly cleaning: Ref<boolean>;
  /** Whether Pitrus keeps the master key for this administrator: read once a restore asks for the keys of its backups. */
  readonly masterKept: Ref<boolean>;
  /** The name of the platform Pitrus drives, for the words that name it ("to do on Dokploy"); read once. */
  readonly platform: Ref<string | undefined>;
  readonly open: ComputedRef<boolean>;
  readonly resumable: ComputedRef<boolean>;
  readonly cleanable: ComputedRef<boolean>;
  readonly keyAsked: ComputedRef<boolean>;
  readonly chainKeysAsked: ComputedRef<boolean>;
  readonly load: () => Promise<void>;
  readonly run: (acknowledged: boolean) => Promise<void>;
  readonly cleanUp: () => Promise<void>;
  /** Stops reading the procedure again, when the page goes. */
  readonly stop: () => void;
}

const KEY: InjectionKey<ProcedurePage> = Symbol("procedure-page");

/** Creates the state of the page of the procedure `id`, and provides it to the parts of the page. */
export function provideProcedurePage(id: Readonly<Ref<string>>): ProcedurePage {
  const procedure = ref<ProcedureView>();
  const error = ref<ErrorCode>();
  const busy = ref(false);
  const agreed = ref(false);
  const agreedStep = ref<string>();
  const cleaning = ref(false);
  const masterKept = ref(true);
  const platform = ref<string>();
  let platformAsked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Whether the procedure can be resumed or cleaned up from here: when it stopped, and when it waits for a step that
   * this session does not hold (another session ran it, the server restarted, or the time to report it ended): run
   * again, it shows the step anew.
   */
  const open = computed(() => {
    const shown = procedure.value;
    if (shown === undefined) {
      return false;
    }
    if (shown.state === "awaiting-person") {
      return shown.pending === null;
    }
    return !["finished", "cleaned-up", "running", "cleaning-up"].includes(shown.state);
  });
  /**
   * Whether the keys of a restore's backups are asked for here: the run said so, or the restore still needs them and
   * this session does not hold them, while it can go on.
   */
  const chainKeysAsked = computed(() => {
    const shown = procedure.value;
    if (error.value === "chain_keys_needed") {
      return true;
    }
    return (
      shown?.chainKeys?.needed === true &&
      !shown.chainKeys.held &&
      shown.detail?.phase !== "clean-up" &&
      ["ready", "interrupted", "blocked", "unconfirmed"].includes(shown.state)
    );
  });
  /** Whether a key is asked for here: its button is then the screen's primary one, and the run's is not. */
  const keyAsked = computed(
    () => error.value === "signing_key_needed" || error.value === "main_password_needed" || chainKeysAsked.value,
  );
  /** Whether the procedure goes on by a run: one that stopped cleaning up goes on by a clean-up only. */
  const resumable = computed(() => procedure.value?.detail?.phase !== "clean-up");
  /**
   * Whether a clean-up may undo the procedure: not once the agent follows the database, or has let it go, nor a repoint
   * once the agent was told to let the original go.
   */
  const cleanable = computed(() => {
    const shown = procedure.value;
    if (shown?.kind === "install-agent") return true;
    const past = shown?.kind === "repoint" ? "agent-abandon" : "agent";
    return shown?.kind !== "discard" && shown?.finished.some((step) => step.id === past) !== true;
  });

  function schedule(): void {
    clearTimeout(timer);
    const state = procedure.value?.state;
    if (state === "running" || state === "cleaning-up") {
      timer = setTimeout(() => void load(), 2000);
    } else if (state === "waiting" && error.value === undefined) {
      // A key asked for stops the checks: the person resumes the procedure once it is handed over.
      timer = setTimeout(() => void check(), 15_000);
    }
  }

  async function load(): Promise<void> {
    try {
      procedure.value = await api.procedure(id.value);
      if (!platformAsked) {
        platformAsked = true;
        platform.value = (await api.settings().catch(() => undefined))?.platform;
      }
      if (procedure.value.chainKeys?.needed === true) {
        masterKept.value = (await api.keys()).masterKey?.kept === true;
      }
    } catch (failure) {
      error.value = errorCode(failure);
    }
    schedule();
  }

  /**
   * While the procedure waits on its agent: the server reads the agent's state, with no key, and runs the procedure
   * only once the wait is over. Nothing is shown busy meanwhile.
   */
  async function check(): Promise<void> {
    try {
      await api.runProcedure(id.value, false, true);
    } catch (failure) {
      error.value = errorCode(failure);
    }
    await load();
  }

  async function run(acknowledged: boolean): Promise<void> {
    busy.value = true;
    error.value = undefined;
    try {
      if (acknowledged && procedure.value?.state === "unconfirmed") {
        agreedStep.value = procedure.value.detail?.step;
      }
      await api.runProcedure(id.value, acknowledged);
      agreed.value = false;
    } catch (failure) {
      error.value = errorCode(failure);
    }
    // Busy until the procedure is read again, so that no button acts on the state it had before.
    await load();
    busy.value = false;
  }

  async function cleanUp(): Promise<void> {
    busy.value = true;
    error.value = undefined;
    let close = false;
    try {
      await api.cleanUpProcedure(id.value);
      close = true;
    } catch (failure) {
      error.value = errorCode(failure);
    }
    // Busy, and the dialog open, until the procedure is read again.
    await load();
    if (close) cleaning.value = false;
    busy.value = false;
  }

  function stop(): void {
    clearTimeout(timer);
  }

  const page: ProcedurePage = {
    id,
    procedure,
    error,
    busy,
    agreed,
    agreedStep,
    cleaning,
    masterKept,
    platform,
    open,
    resumable,
    cleanable,
    keyAsked,
    chainKeysAsked,
    load,
    run,
    cleanUp,
    stop,
  };
  provide(KEY, page);
  return page;
}

/** The state of the procedure's page this part belongs to. */
export function useProcedurePage(): ProcedurePage {
  const page = inject(KEY);
  if (page === undefined) {
    throw new Error("A part of a procedure's page is shown outside of it.");
  }
  return page;
}
