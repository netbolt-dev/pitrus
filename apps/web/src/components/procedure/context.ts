// The state of a procedure's page (docs/adr/0027), shared by its head and its panels: the procedure as last read, the
// error of the page, whether a request is under way, and what runs it on or undoes it. The page creates it and
// provides it; each part of the page injects it. While the procedure waits for the agent, the page asks the server to
// look again every 15 seconds; while it runs, it reads its state every 2 seconds. A procedure the person has just
// confirmed in a dialog starts as the page opens. When this browser remembers the keys (docs/adr/0054), it hands over
// alone those the server lacks, and a procedure one of them stopped goes on by itself: but one that loses data, only on
// the page where the person ran it, never on that of someone who comes to look.
import { computed, type ComputedRef, inject, type InjectionKey, provide, type Ref, ref } from "vue";

import { api, type ErrorCode, type ProcedureKind, type ProcedureView } from "../../api.js";
import { remembersKeys, withKeys } from "../../keys/handover.js";
import { errorCode } from "../../passkeys.js";
import { type NextProtection, type Planned, takePlanned } from "../../procedures/planned.js";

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
  /** Whether the platform's key is sealed: a passkey then opens it here, rather than in the settings. */
  readonly keySealed: Ref<boolean>;
  /** The protection asked with this agent's installation, to plan once the agent is in place. */
  readonly next: Ref<NextProtection | undefined>;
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

/** The notices the dialog that protects a database already says. */
const ACCEPTED_AHEAD = ["restart", "connection-strings"];
/** The errors that stop a procedure for want of a key. */
const KEYS = ["platform_key_needed", "signing_key_needed", "chain_keys_needed"];

/** The procedures that lose nothing: any page of theirs carries them on once a key is back. */
const LOSES_NOTHING: readonly ProcedureKind[] = [
  "install-agent",
  "update-agent",
  "activate",
  "restore",
  "copy-back-check",
];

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
  const keySealed = ref(false);
  const next = ref<NextProtection>();
  /** Whether this browser hands the keys over alone: the page then asks for none. */
  const alone = ref(false);
  /** What was planned with this procedure, its start apart: the acceptance of its restart. */
  let planned: Planned | undefined;
  /** When this page last ran on a procedure a missing key had stopped: not again at once, if it stops again. */
  let resumedAt = 0;
  /** Whether the person ran the procedure from this page. */
  let ranHere = false;
  let platformAsked = false;
  /** The procedure this state is of: the page goes from one to the next without being made again. */
  let shownId: string | undefined;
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
      !(alone.value && masterKept.value) &&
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

  /**
   * Asks the server to run the procedure, handing over alone the keys it lacks. One that stopped cleaning up, on a key
   * or on a step the person had to report, goes on with its clean-up; the server knows by itself which of the two an
   * automatic run goes on with.
   */
  function runOnServer(shown: ProcedureView, acknowledged: boolean, automatic = false): Promise<unknown> {
    const cleansUp = !automatic && shown.detail?.phase === "clean-up";
    return withKeys(
      () => (cleansUp ? api.cleanUpProcedure(shown.id) : api.runProcedure(shown.id, acknowledged, automatic)),
      { procedure: shown },
    );
  }

  /**
   * Runs the procedure on without a click, where the person has nothing to decide: it was confirmed just before this
   * page opened, its restart was accepted then, or a key this browser remembers is all that stopped it.
   */
  async function goOnAlone(shown: ProcedureView, starts: boolean): Promise<boolean> {
    const accepted =
      shown.state === "unconfirmed" &&
      planned?.restartAccepted === true &&
      (shown.detail?.notices ?? []).every((notice) => ACCEPTED_AHEAD.includes(notice));
    const stopped =
      shown.state === "interrupted" &&
      (shown.detail?.phase !== "clean-up" || shown.goingBack) &&
      KEYS.includes(shown.detail?.error ?? "") &&
      (ranHere || LOSES_NOTHING.includes(shown.kind)) &&
      Date.now() - resumedAt > 60_000 &&
      (await remembersKeys());
    // The person may have left for the page of another procedure meanwhile.
    if (shown.id !== id.value) return false;
    if (!accepted && !stopped && !(starts && shown.state === "ready")) return false;
    ranHere = true;
    if (stopped) resumedAt = Date.now();
    if (accepted) {
      planned = undefined;
      agreedStep.value = shown.detail?.step;
    }
    await runOnServer(shown, accepted);
    return true;
  }

  async function load(): Promise<void> {
    const target = id.value;
    /** Whether the page went on to another procedure, whose own reading shows it: this one then changes nothing. */
    const left = (): boolean => id.value !== target;
    if (shownId !== target) {
      // Nothing of the procedure before carries over: least of all a restart accepted for it.
      clearTimeout(timer);
      shownId = target;
      planned = undefined;
      next.value = undefined;
      procedure.value = undefined;
      error.value = undefined;
      agreed.value = false;
      agreedStep.value = undefined;
      resumedAt = 0;
      ranHere = false;
    }
    const arrival = takePlanned(target);
    if (arrival !== undefined) {
      planned = arrival;
      next.value = arrival.next;
    }
    try {
      alone.value = await remembersKeys();
      let shown = await api.procedure(target);
      // A run may come back stopped at the restart accepted beforehand: it goes on until nothing is left to do alone.
      let starts = arrival !== undefined;
      while (await goOnAlone(shown, starts)) {
        starts = false;
        shown = await api.procedure(target);
      }
      if (left()) return;
      procedure.value = shown;
      if (!platformAsked) {
        platformAsked = true;
        const settings = await api.settings().catch(() => undefined);
        platform.value = settings?.platform;
        keySealed.value = settings?.platformAccess?.mode === "sealed";
      }
      if (shown.chainKeys?.needed === true) {
        masterKept.value = (await api.keys()).masterKey?.kept === true;
      }
    } catch (failure) {
      if (left()) return;
      error.value = errorCode(failure);
      // A start refused leaves the procedure as it is, with its button: read again, without another start.
      const shown = procedure.value ?? (await api.procedure(target).catch(() => undefined));
      if (!left()) procedure.value = shown;
    }
    if (!left()) schedule();
  }

  /**
   * While the procedure waits on its agent: the server reads the agent's state, with no key, and runs the procedure
   * only once the wait is over. Nothing is shown busy meanwhile.
   */
  async function check(): Promise<void> {
    const shown = procedure.value;
    if (shown === undefined) return;
    try {
      await runOnServer(shown, false, true);
    } catch (failure) {
      if (shown.id === id.value) error.value = errorCode(failure);
    }
    if (shown.id === id.value) await load();
  }

  async function run(acknowledged: boolean): Promise<void> {
    const shown = procedure.value;
    if (shown === undefined) return;
    busy.value = true;
    error.value = undefined;
    ranHere = true;
    try {
      if (acknowledged && shown.state === "unconfirmed") {
        agreedStep.value = shown.detail?.step;
      }
      await runOnServer(shown, acknowledged);
      agreed.value = false;
    } catch (failure) {
      error.value = errorCode(failure);
    }
    // Busy until the procedure is read again, so that no button acts on the state it had before.
    await load();
    busy.value = false;
  }

  async function cleanUp(): Promise<void> {
    const shown = procedure.value;
    if (shown === undefined) return;
    busy.value = true;
    error.value = undefined;
    let close = false;
    try {
      await withKeys(() => api.cleanUpProcedure(shown.id), { procedure: shown });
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
    keySealed,
    next,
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
