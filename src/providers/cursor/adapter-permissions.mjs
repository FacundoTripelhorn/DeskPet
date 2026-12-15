import { randomUUID } from "node:crypto";
import { ProviderEvent } from "./adapter-events.mjs";
import { EXECUTE, answerableRequest, requestFingerprint } from "./approvals.mjs";
import { Decision, decidePermission } from "./permissions.mjs";

/**
 * `session/request_permission` for `CursorAdapter`. Every request is rejected unless a person
 * allows that one exact command once (`answerPermission`); `allow-always` is never selected.
 */

/** Why a held request was answered. */
export const Settle = Object.freeze({
  ALLOWED: "allowed",
  DENIED: "denied",
  CHANGED: "changed",
  EXPIRED: "expired",
  STOPPED: "stopped",
  CLOSED: "closed",
  ENDED: "ended",
  DISCONNECTED: "disconnected",
  UNKNOWN: "unknown",
  /** Nothing can show the request: Dinosaurio was put away or DeskPet is quitting. */
  HIDDEN: "hidden",
});
const ALLOW = "allow";
const SELECTED = "selected";
/** Answers that end a request as ACP requires for a cancelled turn. */
/** @type {Set<SettleReason>} */
const CANCELLING = new Set([Settle.STOPPED, Settle.CLOSED, Settle.ENDED]);

/**
 * @typedef {import("./adapter.mjs").CursorAdapter} CursorAdapter
 * @typedef {typeof Settle[keyof typeof Settle]} SettleReason
 * The raw `session/request_permission` params: nothing in them is trusted until checked.
 * @typedef {{ sessionId?: unknown, toolCall?: { toolCallId?: unknown, title?: unknown, kind?: unknown } | null, options?: unknown }} PermissionParams
 * @typedef {{ id?: number | string | null, params?: PermissionParams }} PermissionMessage
 * @typedef {{
 *   requestId: string, rpcId: number | string, generation: number, sessionId: string, toolCallId: string,
 *   command: string, details: Array<[string, string]>, serialized: string, allowOptionId: string,
 *   rejectOptionId: string, fingerprint: string, timer: unknown,
 * }} HeldPermission
 * @typedef {{ ok: boolean, decision?: string, reason: string }} PermissionAnswer
 * @typedef {{ toolCallId: string, command: string, details: Array<[string, string]>, serialized: string, allowOptionId: string, rejectOptionId: string }} HoldRequest
 */

/**
 * Keep a request open for a person. Nothing is answered here: the request waits for
 * `answerPermission`, its expiry, Stop, the end of the turn, a disconnect, or `dispose`, and
 * whichever comes first answers it, once.
 * @param {CursorAdapter} adapter @param {number | string} rpcId
 * @param {{ request: HoldRequest, title: unknown }} held
 */
function holdPermission(adapter, rpcId, { request, title }) {
  const requestId = randomUUID();
  const sessionId = adapter.sessionId;
  /** @type {HeldPermission} */
  const entry = {
    requestId, rpcId, generation: adapter.generation, sessionId, toolCallId: request.toolCallId, command: request.command,
    details: request.details, serialized: request.serialized, allowOptionId: request.allowOptionId, rejectOptionId: request.rejectOptionId,
    fingerprint: requestFingerprint({ requestId, sessionId, toolCallId: request.toolCallId, serialized: request.serialized }),
    timer: null,
  };
  entry.timer = adapter.setTimer(() => settlePermission(adapter, requestId, Settle.EXPIRED), adapter.permissionTimeoutMs);
  /** @type {{ unref?: () => unknown } | null} */ (entry.timer)?.unref?.();
  adapter.pendingPermissions.set(requestId, entry);
  adapter.emit({
    type: ProviderEvent.PERMISSION_REQUESTED, sessionId, interactive: true, requestId, kind: EXECUTE,
    title: typeof title === "string" ? title : "", command: entry.command, details: entry.details.map(([name, text]) => [name, text]),
    fingerprint: entry.fingerprint, timeoutMs: adapter.permissionTimeoutMs, pending: adapter.pendingPermissions.size,
  });
}

/**
 * The automatic path: answer at once, and report it.
 * @param {CursorAdapter} adapter @param {number | string} rpcId @param {{ params: PermissionParams, restoring: boolean, reason: string }} request
 */
function decideNow(adapter, rpcId, { params, restoring, reason }) {
  const decision = decidePermission(params, { cancelRequested: adapter.cancelRequested || restoring });
  const sessionId = typeof params.sessionId === "string" ? params.sessionId : adapter.sessionId;
  try {
    adapter.connection.respond(rpcId, { outcome: decision.outcome });
  } catch (error) {
    adapter.emit({ type: ProviderEvent.RUN_FAILED, sessionId, message: error instanceof Error ? error.message : String(error) });
    return;
  }
  const why = reason ? { reason } : {};
  adapter.emit({
    type: ProviderEvent.PERMISSION_REQUESTED, sessionId, decision: decision.decision,
    title: params.toolCall?.title ?? "", kind: params.toolCall?.kind ?? "", ...why,
  });
  adapter.emit({ type: ProviderEvent.PERMISSION_DECIDED, sessionId, decision: decision.decision, ...why, pending: adapter.pendingPermissions.size });
  if (decision.alsoCancel && adapter.sessionId) {
    try {
      adapter.cancel(adapter.sessionId);
    } catch {
      // The permission was already cancelled. A dead process cannot be cancelled again.
    }
  }
}

/** @param {CursorAdapter} adapter @param {PermissionMessage} message */
export function onPermission(adapter, message) {
  if (message.id == null) return;
  const params = message.params ?? {};
  const toolCallId = params.toolCall?.toolCallId;
  const observed = typeof toolCallId === "string" ? adapter.observedTools.get(toolCallId) : undefined;
  let reason = "";
  // Never authorize a tool while session/load is replaying history.
  const restoring = adapter.phase === "load";
  if (adapter.interactivePermissions && !adapter.cancelRequested && !adapter.disposed && !restoring) {
    const request = answerableRequest(params, observed, {
      session: adapter.sessionId, busy: adapter.busy, pending: adapter.pendingPermissions.size,
    });
    if (request.ok) {
      // `answerableRequest` fills every field of a request it accepts.
      holdPermission(adapter, message.id, { request: /** @type {HoldRequest} */ (request), title: params.toolCall?.title });
      return;
    }
    reason = request.reason ?? "";
  }
  decideNow(adapter, message.id, { params, restoring, reason });
}

/**
 * A person's answer to one held request. Allow once is sent only when the request is still
 * waiting, belongs to this process and session, the fingerprint is the one that was shown, and
 * the tool call still has exactly the structured input that was shown. Anything else answers
 * nothing, or denies. Each request is answered at most once.
 * @param {CursorAdapter} adapter @param {{ requestId?: unknown, decision?: unknown, fingerprint?: unknown }} answer
 * @returns {PermissionAnswer}
 */
export function answerPermission(adapter, { requestId, decision, fingerprint }) {
  if (adapter.disposed) return { ok: false, reason: Settle.CLOSED };
  const entry = typeof requestId === "string" ? adapter.pendingPermissions.get(requestId) : undefined;
  if (!entry) return { ok: false, reason: Settle.UNKNOWN };
  const id = entry.requestId;
  if (entry.generation !== adapter.generation || entry.sessionId !== adapter.sessionId || adapter.disconnected || adapter.connection.dead) {
    return settlePermission(adapter, id, Settle.DISCONNECTED);
  }
  if (decision !== ALLOW) return settlePermission(adapter, id, Settle.DENIED);
  if (fingerprint !== entry.fingerprint) return settlePermission(adapter, id, Settle.CHANGED);
  const observed = adapter.observedTools.get(entry.toolCallId);
  if (!observed || observed.conflict || observed.kind !== EXECUTE || observed.serialized !== entry.serialized) {
    return settlePermission(adapter, id, Settle.CHANGED);
  }
  return settlePermission(adapter, id, Settle.ALLOWED);
}

/** Answer every request that is waiting, for one reason (Stop, end of turn, put away, quit). @param {CursorAdapter} adapter @param {SettleReason} reason */
export function settleAllPermissions(adapter, reason) {
  for (const requestId of [...adapter.pendingPermissions.keys()]) settlePermission(adapter, requestId, reason);
}

/** @param {HeldPermission} entry @param {SettleReason} reason */
function outcomeFor(entry, reason) {
  if (CANCELLING.has(reason)) return { outcome: Decision.CANCELLED };
  if (reason === Settle.DISCONNECTED) return null;
  return { outcome: SELECTED, optionId: reason === Settle.ALLOWED ? entry.allowOptionId : entry.rejectOptionId };
}

/**
 * Answer one held request and forget it. The entry is removed before anything is written, so
 * no second answer can follow. Stop and closing answer "cancelled" (ACP's rule for a cancelled
 * turn); a lost process answers nothing; everything else that is not "allowed" selects
 * reject-once.
 * @param {CursorAdapter} adapter @param {string} requestId @param {SettleReason} reason @returns {PermissionAnswer}
 */
export function settlePermission(adapter, requestId, reason) {
  const entry = adapter.pendingPermissions.get(requestId);
  if (!entry) return { ok: false, reason: Settle.UNKNOWN };
  adapter.pendingPermissions.delete(requestId);
  adapter.clearTimer(entry.timer);
  const allow = reason === Settle.ALLOWED;
  const outcome = outcomeFor(entry, reason);
  let delivered = false;
  if (outcome && entry.generation === adapter.generation) {
    try {
      adapter.connection.respond(entry.rpcId, { outcome });
      delivered = true;
    } catch {
      // The process is gone; it cannot run what was never approved.
    }
  }
  const decision = allow && delivered ? Decision.ALLOW_ONCE : outcome?.outcome === Decision.CANCELLED ? Decision.CANCELLED : Decision.REJECT;
  const finalReason = allow && !delivered ? Settle.DISCONNECTED : reason;
  adapter.emit({
    type: ProviderEvent.PERMISSION_DECIDED, sessionId: entry.sessionId, interactive: true, requestId, decision,
    reason: finalReason, command: entry.command, pending: adapter.pendingPermissions.size,
  });
  return { ok: allow ? delivered : true, decision, reason: finalReason };
}
