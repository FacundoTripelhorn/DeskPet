/**
 * Permission requests of one conversation: the commands waiting for the person, what each
 * decision says on the reply, and the requests DeskPet rejected without asking.
 */
import { Settle } from "../providers/cursor/adapter-permissions.mjs";
import { EXECUTE, Rejection } from "../providers/cursor/approvals.mjs";
import { Decision } from "../providers/cursor/permissions.mjs";
import { StepStatus } from "./conversation-status.mjs";
import { WAITING_FOR_PERMISSION, activityLabel } from "./messages.mjs";
import { activityFromTools, beginAssistant, pushStep, stepText, streamingAssistant } from "./runtime-messages.mjs";
import { sanitizeUserText } from "./text.mjs";

const MAX_PERMISSIONS = 8;
/** A command longer than this is shortened in step titles and desktop hints, never on the card. */
const MAX_STEP_COMMAND = 160;

/** What a decision step says after the command, by the adapter's reason. */
const APPROVAL_OUTCOME = Object.freeze({
  [Settle.DENIED]: "you said no",
  [Settle.STOPPED]: "stopped",
  [Settle.EXPIRED]: "no answer in 10 min",
  [Settle.DISCONNECTED]: "Cursor disconnected",
  [Settle.HIDDEN]: "Dinosaurio was put away",
  [Settle.CHANGED]: "the request changed after it was shown",
  [Settle.ENDED]: "the reply ended first",
  [Settle.CLOSED]: "DeskPet closed",
});

/** Why a permission was rejected without asking (the automatic path), by reason. */
const AUTOMATIC_OUTCOME = Object.freeze({
  [Rejection.NOT_COMMAND]: "DeskPet only asks about commands",
  [Rejection.UNVERIFIED]: "DeskPet couldn't see exactly what it was",
  [Rejection.TOO_LONG]: "too long to show in full",
  [Rejection.TOO_MANY]: "too many requests at once",
  [Rejection.NO_OPTIONS]: "Cursor offered no one-time choice",
  [Rejection.OTHER_SESSION]: "it wasn't for this conversation",
});

export const PERMISSION_REJECTION_EXPLANATION =
  "DeskPet rejected this permission. Shell commands, writes, and other tool requests are not approved automatically, and allow-always is never selected. Only a command Cursor describes exactly waits for Allow once or Deny. Some agent reads and searches still run without asking, so the selected folder is not a confinement boundary.";

/**
 * @typedef {import("./runtime-messages.mjs").MessageWindow} MessageWindow
 * @typedef {import("./runtime-messages.mjs").LiveTool} LiveTool
 * @typedef {{
 *   disposed?: boolean,
 *   settleAllPermissions(reason: string): void,
 *   answerPermission(answer: { requestId: string, decision: string, fingerprint: string }): import("../providers/cursor/adapter-permissions.mjs").PermissionAnswer,
 * }} ApprovalSource
 * @typedef {{
 *   requestId: string,
 *   conversationId: string,
 *   messageId: string,
 *   adapter: ApprovalSource,
 *   command: string,
 *   details: Array<[string, string]>,
 *   fingerprint: string,
 *   createdAt: number,
 *   expiresAt: number,
 * }} Approval
 * @typedef {{ title: string, kind: string, decision: string, explanation: string }} PermissionRow
 * @typedef {{ title: string, kind: string, decision: string }} PendingPermission
 * @typedef {MessageWindow & {
 *   conversation: { id: string },
 *   approvals: Approval[],
 *   permissions: PermissionRow[],
 *   pendingPermission: PendingPermission | null,
 *   tools: LiveTool[],
 *   activity: string | null,
 *   now: () => number,
 *   hooks: { shouldDenyApprovals(): boolean },
 *   touch(): void,
 *   persist(immediate?: boolean): void,
 * }} ApprovalHost
 * @typedef {{ type?: unknown, [field: string]: unknown }} PermissionEvent
 */

/**
 * @param {Readonly<Record<string, string>>} table
 * @param {string} reason
 * @returns {string | null}
 */
function outcome(table, reason) {
  return reason && Object.hasOwn(table, reason) ? table[reason] : null;
}

/**
 * @param {unknown} decision
 * @param {string} [reason]
 */
export function permissionExplanation(decision, reason = "") {
  if (decision === Decision.ALLOW_ONCE) {
    return "You allowed this command once. DeskPet sent Cursor's one-time option; a new request asks again. The selected folder is not a confinement boundary.";
  }
  const asked = outcome(APPROVAL_OUTCOME, reason);
  if (asked) {
    return `DeskPet did not allow this command (${asked}). Nothing is approved automatically, and allow-always is never selected.`;
  }
  const automatic = outcome(AUTOMATIC_OUTCOME, reason);
  if (automatic) {
    return `DeskPet rejected this without asking: ${automatic}. Only commands Cursor describes exactly can be allowed once. Some agent reads and searches still run without asking, so the selected folder is not a confinement boundary.`;
  }
  if (decision === Decision.REJECT) return PERMISSION_REJECTION_EXPLANATION;
  if (decision === Decision.CANCELLED || decision === Decision.CANCELLED_NO_REJECT_OPTION) {
    return "DeskPet cancelled this permission request instead of approving it. Some agent reads and searches can still run without asking, so the selected folder is not a confinement boundary.";
  }
  return "DeskPet did not grant this permission. Nothing is approved automatically, and the selected folder is not a confinement boundary.";
}

/** @param {unknown} value */
function reasonOf(value) {
  return typeof value === "string" ? value : "";
}

/**
 * @param {ApprovalHost} host
 * @param {PermissionRow} row
 */
function pushPermission(host, row) {
  host.permissions.push(row);
  if (host.permissions.length > MAX_PERMISSIONS) host.permissions.shift();
}

/**
 * Waiting requests of this conversation, as the panel shows them.
 * @param {ApprovalHost} host
 */
export function approvalsSnapshot(host) {
  return host.approvals
    .filter((approval) => approval.conversationId === host.conversation.id)
    .map((approval) => ({
      requestId: approval.requestId,
      conversationId: approval.conversationId,
      messageId: approval.messageId,
      command: approval.command,
      details: approval.details.map(([name, text]) => [name, text]),
      fingerprint: approval.fingerprint,
      createdAt: approval.createdAt,
      expiresAt: approval.expiresAt,
    }));
}

/** @param {ApprovalHost} host */
export function waitingApprovals(host) {
  return host.approvals.filter((approval) => approval.conversationId === host.conversation.id).length;
}

/** @param {unknown} value */
function detailsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry) => Array.isArray(entry) && entry.length === 2)
    .map(([name, text]) => /** @type {[string, string]} */ ([String(name), String(text)]));
}

/**
 * The adapter holds a request for the person. It belongs to this conversation and to the
 * adapter that raised it, and to the reply being written. If nothing can show it (Dinosaurio
 * put away, DeskPet quitting) it is denied at once.
 * @param {ApprovalHost} host
 * @param {PermissionEvent} event
 * @param {ApprovalSource | null | undefined} source
 */
export function holdApproval(host, event, source) {
  const requestId = typeof event.requestId === "string" ? event.requestId : "";
  if (!requestId || !source || host.approvals.some((approval) => approval.requestId === requestId)) return;
  const createdAt = host.now();
  const timeoutMs = typeof event.timeoutMs === "number" && Number.isFinite(event.timeoutMs) ? event.timeoutMs : 0;
  host.approvals.push({
    requestId,
    conversationId: host.conversation.id,
    messageId: beginAssistant(host).id,
    adapter: source,
    command: String(event.command ?? ""),
    details: detailsOf(event.details),
    fingerprint: String(event.fingerprint ?? ""),
    createdAt,
    expiresAt: createdAt + timeoutMs,
  });
  if (host.hooks.shouldDenyApprovals()) queueMicrotask(() => denyApprovals(host, Settle.HIDDEN));
}

/**
 * The adapter answered a held request: drop it and record what happened on its reply.
 * @param {ApprovalHost} host
 * @param {PermissionEvent} event
 */
export function recordApproval(host, event) {
  const at = host.approvals.findIndex((approval) => approval.requestId === event.requestId);
  const approval = at >= 0 ? host.approvals.splice(at, 1)[0] : null;
  const allowed = event.decision === Decision.ALLOW_ONCE;
  const reason = reasonOf(event.reason);
  const raw = stepText(approval?.command ?? event.command ?? "") || "a command";
  const command = raw.length > MAX_STEP_COMMAND ? `${raw.slice(0, MAX_STEP_COMMAND - 1)}…` : raw;
  pushPermission(host, {
    title: command,
    kind: EXECUTE,
    decision: String(event.decision || ""),
    explanation: permissionExplanation(event.decision, reason),
  });
  const reply = (approval && host.messages.find((message) => message.id === approval.messageId)) ?? streamingAssistant(host);
  if (reply) {
    pushStep(reply, {
      id: `permission-${String(event.requestId)}`,
      title: allowed ? `Allowed once · ${command}` : `Didn't run ${command} · ${outcome(APPROVAL_OUTCOME, reason) ?? "not allowed"}`,
      kind: EXECUTE,
      status: allowed ? StepStatus.ALLOWED : reason === Settle.EXPIRED ? StepStatus.EXPIRED : StepStatus.DENIED,
    });
    host.touch();
    host.persist(true);
  }
  host.activity = host.approvals.length ? WAITING_FOR_PERMISSION : activityFromTools(host.tools);
}

/**
 * Deny every waiting request of this conversation for one reason.
 * @param {ApprovalHost} host
 * @param {string} reason
 */
export function denyApprovals(host, reason) {
  for (const adapter of new Set(host.approvals.map((approval) => approval.adapter))) {
    if (adapter && !adapter.disposed) adapter.settleAllPermissions(reason);
  }
  // A request whose adapter is already gone cannot be answered any more; forget it.
  host.approvals = host.approvals.filter((approval) => approval.adapter && !approval.adapter.disposed);
}

/**
 * Cursor asked for a permission. A command the person can answer is held; anything else is
 * remembered until the adapter reports how it rejected it.
 * @param {ApprovalHost} host
 * @param {PermissionEvent} event
 * @param {ApprovalSource | null | undefined} source
 */
export function noteRequest(host, event, source) {
  host.activity = activityLabel(event);
  if (event.interactive === true) {
    holdApproval(host, event, source);
    return;
  }
  host.pendingPermission = {
    title: stepText(event.title || "Tool"),
    kind: sanitizeUserText(event.kind || ""),
    decision: String(event.decision || ""),
  };
}

/**
 * The adapter decided a permission. Only the decision is kept on the reply, never the request.
 * @param {ApprovalHost} host
 * @param {PermissionEvent} event
 */
export function noteDecision(host, event) {
  if (event.interactive === true) {
    recordApproval(host, event);
    return;
  }
  const pending = host.pendingPermission;
  host.pendingPermission = null;
  const reason = reasonOf(event.reason);
  pushPermission(host, {
    title: pending?.title || "Tool",
    kind: pending?.kind || "",
    decision: String(event.decision || pending?.decision || ""),
    explanation: permissionExplanation(event.decision || pending?.decision, reason),
  });
  const reply = streamingAssistant(host);
  if (reply) {
    const title = stepText(pending?.title || "Tool") || "Tool";
    const automatic = outcome(AUTOMATIC_OUTCOME, reason);
    pushStep(reply, {
      id: `permission-${reply.steps?.length ?? 0}`,
      title: automatic ? `Didn't run ${title} · ${automatic}` : title,
      kind: sanitizeUserText(pending?.kind || ""),
      status: StepStatus.DENIED,
    });
    host.persist(false);
  }
  host.activity = activityFromTools(host.tools);
}
