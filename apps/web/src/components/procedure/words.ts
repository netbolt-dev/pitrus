// The words of a procedure's page (docs/adr/0027): the name of each kind, the label of each step, each state with its
// tone, and why a procedure is blocked. The head, the steps and the cards of the page share them.
import type { ProcedureState, ProcedureView } from "../../api.js";
import type { MessageKey } from "../../i18n/messages.js";
import type { Tone } from "../../kit/index.js";

export const KINDS = {
  "install-agent": "procedure.kindInstall",
  "update-agent": "procedure.kindUpdateAgent",
  activate: "procedure.kindActivate",
  deactivate: "procedure.kindDeactivate",
  restore: "procedure.kindRestore",
  discard: "procedure.kindDiscard",
  "copy-back-check": "procedure.kindCopyBackCheck",
  "copy-back": "procedure.kindCopyBack",
  repoint: "procedure.kindRepoint",
} as const satisfies Record<ProcedureView["kind"], MessageKey>;

const STEPS: Record<string, MessageKey> = {
  certificate: "procedure.stepCertificate",
  deploy: "procedure.stepDeploy",
  reporting: "procedure.stepReporting",
  resumed: "procedure.stepResumed",
  "deploy-former": "procedure.stepDeployFormer",
  "resumed-former": "procedure.stepResumedFormer",
  "check-before": "procedure.stepCheckBefore",
  configure: "procedure.stepConfigure",
  restart: "procedure.stepRestart",
  "check-after": "procedure.stepCheckAfter",
  account: "procedure.stepAccount",
  agent: "procedure.stepAgent",
  tracking: "procedure.stepTracking",
  abandoned: "procedure.stepAbandoned",
  "write-inputs": "procedure.stepWriteInputs",
  create: "procedure.stepCreate",
  fill: "procedure.stepFill",
  "remove-inputs": "procedure.stepRemoveInputs",
  start: "procedure.stepStart",
  open: "procedure.stepOpen",
  delete: "procedure.stepDelete",
  check: "procedure.stepCheck",
  "stop-applications": "procedure.stepStopApplications",
  copy: "procedure.stepCopy",
  "restart-applications": "procedure.stepRestartApplications",
  prepare: "procedure.stepPrepare",
  "agent-abandon": "procedure.stepAgentAbandon",
  "stop-original": "procedure.stepStopOriginal",
  "configure-copy": "procedure.stepConfigureCopy",
  "restart-copy": "procedure.stepRestartCopy",
  "repoint-applications": "procedure.stepRepointApplications",
  "agent-track": "procedure.stepAgentTrack",
};

/**
 * The label of a step: some depend on the procedure (the agent's step asks for a full backup or lets a database go);
 * `left` when the step's deletion left its objects in the bucket, for its rule to expire.
 */
export function stepKey(kind: ProcedureView["kind"], step: string, left = false): MessageKey {
  if (left && step === "remove-inputs") return "procedure.stepRemoveInputsLeft";
  if (kind === "update-agent" && step === "deploy") return "procedure.stepDeployVersion";
  if (kind === "deactivate" && step === "configure") return "procedure.stepConfigureRemoved";
  if (kind === "copy-back" && step === "agent") return "procedure.stepAgentFullBackup";
  if (kind === "discard" && step === "agent") return "procedure.stepAgentAbandonWorking";
  return STEPS[step] ?? "procedure.steps";
}

export const STATES = {
  ready: ["procedure.stateReady", "none"],
  running: ["procedure.stateRunning", "info"],
  waiting: ["procedure.stateWaiting", "info"],
  unconfirmed: ["procedure.stateUnconfirmed", "warn"],
  blocked: ["procedure.stateBlocked", "err"],
  "awaiting-person": ["procedure.stateAwaitingPerson", "warn"],
  interrupted: ["procedure.stateInterrupted", "err"],
  finished: ["procedure.stateFinished", "ok"],
  "cleaning-up": ["procedure.stateCleaningUp", "info"],
  "cleaned-up": ["procedure.stateCleanedUp", "none"],
} as const satisfies Record<ProcedureState, readonly [MessageKey, Tone]>;

/** The state of a procedure in words: the clean-up of an agent's update goes back to a version, and removes nothing. */
export function stateOf(procedure: Pick<ProcedureView, "state" | "goingBack">): readonly [MessageKey, Tone] {
  if (procedure.goingBack && procedure.state === "cleaning-up") return ["procedure.stateGoingBack", "info"];
  if (procedure.goingBack && procedure.state === "cleaned-up") return ["procedure.stateWentBack", "none"];
  return STATES[procedure.state];
}

/**
 * The button that undoes a procedure that did not finish: a clean-up, or for an agent's update, once it ran, the way
 * back to the former version, which goes on with one that stopped.
 */
export function undoKey(procedure: Pick<ProcedureView, "kind" | "state" | "goingBack">): MessageKey {
  if (procedure.kind !== "update-agent" || procedure.state === "ready") return "procedure.cleanUp";
  return procedure.goingBack ? "procedure.goBackResume" : "procedure.goBack";
}

/** Why a procedure is blocked, in the words of the platform it runs on (`{platform}`). */
export const BLOCKED: Record<string, MessageKey> = {
  "name-taken": "procedure.blockedNameTaken",
  "volume-not-empty": "procedure.blockedVolumeNotEmpty",
  "not-found": "procedure.blockedNotFound",
  "job-failed": "procedure.blockedJobFailed",
  "not-created-by-pitrus": "procedure.blockedNotCreatedByPitrus",
  "unexpected-answer": "procedure.blockedUnexpectedAnswer",
  "object-differs": "procedure.blockedObjectDiffers",
  "input-gone": "procedure.blockedInputGone",
};
