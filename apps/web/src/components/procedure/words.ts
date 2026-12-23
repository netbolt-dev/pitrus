// The words of a procedure's page (docs/adr/0027): the name of each kind, the label of each step, each state with its
// tone, and why a procedure is blocked. The head, the steps and the cards of the page share them.
import type { ProcedureState, ProcedureView } from "../../api.js";
import type { MessageKey } from "../../i18n/messages.js";
import type { Tone } from "../../kit/index.js";

export const KINDS = {
  "install-agent": "procedure.kindInstall",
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
