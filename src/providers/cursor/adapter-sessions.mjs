import { ProviderEvent } from "./adapter-events.mjs";
import { Settle, settleAllPermissions } from "./adapter-permissions.mjs";
import { Method } from "./adapter-protocol.mjs";
import { normalizeSessionListResult, sessionListParams } from "./session-list.mjs";

/**
 * Opening, restoring, listing and prompting Cursor sessions for `CursorAdapter`. One adapter holds
 * at most one write-capable session; every step re-checks that its process (generation) and its
 * reservation are still current after each await.
 */

export const PROMPT_STALL_MESSAGE =
  "The Cursor turn stalled. No new session events arrived. The session is still open. Cancel to stop the turn.";
/** What the open session is doing: `load` replays history, `prompt` runs a turn. */
export const Phase = Object.freeze({ IDLE: "idle", LOAD: "load", PROMPT: "prompt" });
const StopReason = Object.freeze({ CANCELLED: "cancelled", END_TURN: "end_turn" });
const CREATE_CANCELLED = "Cursor session creation was cancelled.";
const RESUME_CANCELLED = "Cursor session resume was cancelled.";

/**
 * @typedef {import("./adapter.mjs").CursorAdapter} CursorAdapter
 * @typedef {typeof Phase[keyof typeof Phase]} PhaseName
 */

/**
 * ACP `session/list`: capability-gated discovery only.
 * Never calls `session/new` or `session/load`, never reserves the write-capable slot, and
 * refuses while a turn or restore is in flight so listing cannot steal the ACP connection.
 * A stalled list soft-times out without killing the shared ACP child (a later send may own it).
 * A listed row is not a DeskPet History entry; local History remains the conversation library.
 * @param {CursorAdapter} adapter @param {{ cwd?: string | null, cursor?: string | null }} query
 */
export async function listSessions(adapter, { cwd = null, cursor = null }) {
  adapter.assertUsable();
  adapter.assertIdleForSessionList();
  await adapter.ensureReady();
  // ensureReady yields even when already resolved; a send/resume may have started meanwhile.
  adapter.assertIdleForSessionList();
  if (adapter.capabilities.list !== true) throw new Error("session/list is not advertised. Refusing to invent provider history.");
  if (adapter.auth.authenticated !== true) {
    throw new Error(adapter.auth.reason || "Cursor login is required before listing provider sessions.");
  }
  const generation = adapter.generation;
  // Soft timeout: reject a stalled list without killing the shared ACP child. A send/resume
  // may start after list was dispatched while idle; hard-killing would abort that turn.
  const result = await adapter.connection.request(Method.SESSION_LIST, sessionListParams({ cwd, cursor }), adapter.timeoutMs, {
    terminateOnTimeout: false,
  });
  adapter.assertGeneration(generation, "session list");
  return normalizeSessionListResult(result);
}

/** @param {CursorAdapter} adapter @param {string | undefined} cwd */
export async function createSession(adapter, cwd) {
  const reservation = adapter.reserveSessionSlot();
  const generation = adapter.generation;
  try {
    adapter.bindCwd(cwd);
    await adapter.ensureReady();
    adapter.assertGeneration(generation, "session creation");
    adapter.assertReservation(reservation, CREATE_CANCELLED);
    const result = /** @type {{ sessionId?: unknown } | null} */ (
      await adapter.connection.request(Method.SESSION_NEW, { cwd: adapter.cwd, mcpServers: [] })
    );
    adapter.assertGeneration(generation, "session creation");
    const sessionId = typeof result?.sessionId === "string" ? result.sessionId : "";
    if (adapter.cancelRequested || adapter.sessionReservation !== reservation) {
      adapter.abandonCreatedSession(sessionId);
      throw new Error(CREATE_CANCELLED);
    }
    if (!sessionId) throw new Error("session/new did not return a sessionId");
    adapter.observedTools.clear();
    adapter.sessionId = sessionId;
    adapter.recoverableSessionId = sessionId;
    return { sessionId };
  } finally {
    adapter.releaseSessionSlot(reservation);
  }
}

/** @param {CursorAdapter} adapter @param {{ cwd?: string, sessionId?: string }} request */
export async function resumeSession(adapter, { cwd, sessionId }) {
  adapter.assertUsable();
  if (!sessionId) throw new Error("resumeSession requires a sessionId");
  const reservation = adapter.reserveSessionSlot();
  const generation = adapter.generation;
  try {
    adapter.bindCwd(cwd);
    await adapter.ensureReady();
    adapter.assertGeneration(generation, "session resume");
    adapter.assertReservation(reservation, RESUME_CANCELLED);
    if (adapter.capabilities.resume !== true) throw new Error("session/load is not advertised. Refusing to fake resume.");
    adapter.phase = Phase.LOAD;
    await adapter.connection.request(Method.SESSION_LOAD, { cwd: adapter.cwd, mcpServers: [], sessionId });
    adapter.assertGeneration(generation, "session resume");
    adapter.assertReservation(reservation, RESUME_CANCELLED);
    if (adapter.cancelRequested) throw new Error(RESUME_CANCELLED);
    adapter.observedTools.clear();
    adapter.sessionId = sessionId;
    adapter.recoverableSessionId = sessionId;
    return { sessionId };
  } finally {
    if (adapter.generation === generation) adapter.phase = Phase.IDLE;
    adapter.releaseSessionSlot(reservation);
  }
}

/** The turn's final event, from its stop reason. @param {CursorAdapter} adapter @param {string} sessionId @param {string} stopReason */
function reportStop(adapter, sessionId, stopReason) {
  if (stopReason === StopReason.CANCELLED) adapter.emit({ type: ProviderEvent.RUN_CANCELLED, sessionId, stopReason });
  else if (stopReason === StopReason.END_TURN) adapter.emit({ type: ProviderEvent.RUN_COMPLETED, sessionId, stopReason });
  else adapter.emit({ type: ProviderEvent.RUN_FAILED, sessionId, stopReason, message: `Unexpected stopReason ${stopReason || "missing"}` });
}

/** @param {CursorAdapter} adapter @param {string} sessionId @param {number} generation */
function stallWatch(adapter, sessionId, generation) {
  return () => {
    if (adapter.generation !== generation || !adapter.busy) return true;
    // Cursor is waiting for a person to answer, not stalled.
    if (adapter.pendingPermissions.size > 0) return false;
    adapter.emit({ type: ProviderEvent.RUN_STALLED, sessionId, message: PROMPT_STALL_MESSAGE });
    return true;
  };
}

/** One prompt turn on the open session. @param {CursorAdapter} adapter @param {{ sessionId: string, text: string }} prompt */
export async function runTurn(adapter, { sessionId, text }) {
  const generation = adapter.generation;
  adapter.busy = true;
  adapter.cancelRequested = false;
  adapter.phase = Phase.PROMPT;
  // Tool descriptions belong to the turn that sent them. A permission in this turn can only
  // name a command described in this turn, even if Cursor reuses a toolCallId.
  adapter.observedTools.clear();
  adapter.emit({ type: ProviderEvent.RUN_STARTED, sessionId });
  try {
    const result = /** @type {{ stopReason?: unknown } | null} */ (await adapter.connection.request(Method.SESSION_PROMPT, {
      sessionId, prompt: [{ type: "text", text }],
    }, adapter.timeoutMs, { idle: true, onIdle: stallWatch(adapter, sessionId, generation) }));
    adapter.assertGeneration(generation, "prompt");
    // A request still open when the turn is over is answered before the turn's final event, so
    // its decision never lands after (and undoes) "completed" or "cancelled".
    settleAllPermissions(adapter, Settle.ENDED);
    const stopReason = typeof result?.stopReason === "string" ? result.stopReason : "";
    reportStop(adapter, sessionId, stopReason);
    return { stopReason };
  } catch (error) {
    settleAllPermissions(adapter, Settle.ENDED);
    const failure = /** @type {Error & { reported?: boolean }} */ (error);
    adapter.emit({ type: ProviderEvent.RUN_FAILED, sessionId, message: failure.message });
    failure.reported = true;
    throw error;
  } finally {
    // Nothing should be left by now; this only guarantees no request outlives its turn.
    settleAllPermissions(adapter, Settle.ENDED);
    if (adapter.generation === generation) {
      adapter.busy = false;
      adapter.phase = Phase.IDLE;
    }
  }
}
