import { AcpOutcome, OptionKind } from "./approvals.mjs";

/** What DeskPet answered to a permission request. */
export const Decision = Object.freeze({
  ALLOW_ONCE: "allow-once",
  REJECT: "reject",
  CANCELLED: "cancelled",
  CANCELLED_NO_REJECT_OPTION: "cancelled-no-reject-option",
});

/**
 * Remember structured tool input for diagnostics.
 * It is not authorization: the agent resolves the executable, and DeskPet cannot
 * prove that a path or a bare `git` name is a trusted binary.
 *
 * @typedef {object} ToolCallRecord
 * @property {unknown} rawInput
 * @property {string} kind
 * @property {string} title
 * @property {boolean} conflict
 * @property {string} serialized
 * @property {boolean} hasCommand
 *
 * @param {Map<string, ToolCallRecord>} store
 * @param {Record<string, any> | null | undefined} update Raw ACP tool-call update.
 */
export function rememberToolCall(store, update) {
  if (!update || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return;
  if (typeof update.toolCallId !== "string" || update.toolCallId.length === 0) return;
  const prev = store.get(update.toolCallId) ?? {
    rawInput: null,
    kind: "",
    title: "",
    conflict: false,
    serialized: "",
    hasCommand: false,
  };
  if (update.rawInput != null) {
    let serialized = "";
    try {
      serialized = JSON.stringify(update.rawInput);
    } catch {
      prev.conflict = true;
      serialized = "";
    }
    if (prev.hasCommand && serialized !== prev.serialized) prev.conflict = true;
    if (serialized) {
      prev.rawInput = update.rawInput;
      prev.serialized = serialized;
      prev.hasCommand = true;
    }
  }
  if (typeof update.kind === "string" && update.kind) {
    if (prev.kind && prev.kind !== update.kind) prev.conflict = true;
    prev.kind = update.kind;
  }
  if (typeof update.title === "string") prev.title = update.title;
  store.set(update.toolCallId, prev);
}

/**
 * @param {unknown} options
 * @param {string} kind
 */
function permissionOption(options, kind) {
  if (!Array.isArray(options)) return null;
  return options.find((option) => option?.kind === kind && typeof option.optionId === "string" && option.optionId.length > 0) ?? null;
}

/**
 * Conservative decision for a real `session/request_permission`.
 * Never selects allow-always or reject-always. Command text, titles, and paths are not trust.
 * This is the automatic path. A person's Allow once goes through `answerPermission` in the
 * adapter (`approvals.mjs`), never through this function. `CursorAdapter` does not
 * set `manualAllowOnce`; that key exists for the spike client only.
 * A missing reject_once option cancels the request and the turn; reject_always is never chosen.
 * @param {Record<string, any> | null | undefined} params Raw ACP `session/request_permission` params.
 * @param {{ cancelRequested?: boolean, manualAllowOnce?: boolean }} [policy]
 */
export function decidePermission(params, policy = {}) {
  if (policy.cancelRequested === true) {
    return { outcome: { outcome: AcpOutcome.CANCELLED }, decision: Decision.CANCELLED };
  }

  const options = Array.isArray(params?.options) ? params.options : [];
  const allowOption = permissionOption(options, OptionKind.ALLOW_ONCE);
  // Only one-time options are ever selected (docs/design.md, Approvals): reject_always would change Cursor's own
  // policy for later requests. Without reject_once the request is cancelled instead.
  const rejectOption = permissionOption(options, OptionKind.REJECT_ONCE);

  if (policy.manualAllowOnce === true && allowOption) {
    return { outcome: { outcome: AcpOutcome.SELECTED, optionId: allowOption.optionId }, decision: Decision.ALLOW_ONCE };
  }

  if (rejectOption) {
    return { outcome: { outcome: AcpOutcome.SELECTED, optionId: rejectOption.optionId }, decision: Decision.REJECT };
  }

  return { outcome: { outcome: AcpOutcome.CANCELLED }, decision: Decision.CANCELLED_NO_REJECT_OPTION, alsoCancel: true };
}
