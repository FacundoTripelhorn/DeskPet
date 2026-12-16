import { resolve } from "node:path";
import { transportFailure } from "./acp-errors.mjs";
import { EventStream, ProviderEvent } from "./adapter-events.mjs";
import { Settle, answerPermission, settleAllPermissions } from "./adapter-permissions.mjs";
import { Method, handshake, onAgentMessage } from "./adapter-protocol.mjs";
import { PERMISSION_TIMEOUT_MS } from "./approvals.mjs";
import { AcpConnection } from "./connection.mjs";
import { capabilitiesFromAgent } from "./events.mjs";
import { Phase, createSession, listSessions, resumeSession, runTurn } from "./adapter-sessions.mjs";

export { ProviderEvent } from "./adapter-events.mjs";
export { PROMPT_STALL_MESSAGE, Phase } from "./adapter-sessions.mjs";

const DEFAULT_TIMEOUT_MS = 180_000;
const NOT_RUNNING = "Cursor ACP process is not running";

/**
 * @typedef {import("./adapter-sessions.mjs").PhaseName} PhaseName
 * @typedef {import("./adapter-events.mjs").AdapterEvent} AdapterEvent
 * @typedef {import("./adapter-permissions.mjs").HeldPermission} HeldPermission
 * @typedef {import("./adapter-protocol.mjs").AuthState} AuthState
 * @typedef {import("./permissions.mjs").ToolCallRecord} ToolCallRecord
 * @typedef {{
 *   cwd?: string, timeoutMs?: number, spawnImpl?: import("./connection.mjs").ConnectionOptions["spawnImpl"],
 *   stopTimings?: import("./connection.mjs").ConnectionOptions["stopTimings"], interactivePermissions?: boolean,
 *   permissionTimeoutMs?: number, setTimer?: (fn: () => void, ms: number) => unknown, clearTimer?: (timer: unknown) => void,
 * }} AdapterOptions
 */

export class CursorAdapter {
  /** @param {AdapterOptions} [options] */
  constructor(options = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.connection = new AcpConnection({
      cwd: this.cwd,
      spawnImpl: options.spawnImpl,
      timeoutMs: this.timeoutMs,
      onUnexpectedExit: (error) => this.onUnexpectedExit(error),
      ...(options.stopTimings ? { stopTimings: options.stopTimings } : {}),
    });
    this.capabilities = capabilitiesFromAgent(null);
    /** @type {AuthState} */
    this.auth = { authenticated: false, method: null };
    this.sessionId = "";
    this.recoverableSessionId = "";
    this.sessionReservation = 0;
    this.reservationSerial = 0;
    this.busy = false;
    this.cancelRequested = false;
    /** @type {PhaseName} */
    this.phase = Phase.IDLE;
    /** @type {Promise<void> | null} */
    this.ready = null;
    this.generation = 0;
    this.disconnected = false;
    this.stream = new EventStream();
    /** @type {Map<string, ToolCallRecord>} */
    this.observedTools = new Map();
    /**
     * Requests a person may answer, by DeskPet's own request id. Off unless the caller
     * asks for it; without it every permission takes the automatic rejection path, as before.
     */
    this.interactivePermissions = options.interactivePermissions === true;
    this.permissionTimeoutMs = typeof options.permissionTimeoutMs === "number" && Number.isFinite(options.permissionTimeoutMs)
      ? options.permissionTimeoutMs : PERMISSION_TIMEOUT_MS;
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? ((/** @type {unknown} */ timer) => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (timer)));
    /** @type {Map<string, HeldPermission>} */
    this.pendingPermissions = new Map();
    this.disposed = false;
    this.events = { [Symbol.asyncIterator]: () => this.stream.iterate() };
    this.connection.on((message) => onAgentMessage(this, message));
  }

  /** @param {import("./adapter-events.mjs").EventListener} listener */
  subscribe(listener) {
    return this.stream.subscribe(listener);
  }

  /** @param {AdapterEvent} event */
  emit(event) {
    this.stream.emit(event);
  }

  async discover() {
    await this.ensureReady();
    return { capabilities: this.capabilities, auth: this.auth };
  }

  async getAuthStatus() {
    await this.ensureReady();
    return this.auth;
  }

  assertIdleForSessionList() {
    if (this.busy || this.phase === Phase.LOAD || this.phase === Phase.PROMPT || this.sessionReservation) {
      throw new Error("Wait for the current Cursor turn or restore to finish before listing sessions.");
    }
  }

  /** ACP `session/list`, discovery only (adapter-sessions.mjs). @param {{ cwd?: string | null, cursor?: string | null }} [query] */
  listSessions(query = {}) {
    return listSessions(this, query);
  }

  /**
   * Read login again after the user may have run `agent login` outside DeskPet.
   * A second authenticate on the same process was not verified, so an open
   * session or a running turn keeps the current process and the cached auth.
   * With no session and no turn, the idle process is stopped on purpose and a
   * new handshake starts in the same directory. That stop is not a disconnect.
   */
  async recheckAuth() {
    this.assertUsable();
    if (this.sessionId || this.sessionReservation || this.busy) return this.auth;
    if (this.connection.running) {
      const pending = this.ready;
      this.ready = null;
      await this.connection.releaseIdleProcess();
      if (pending) {
        try {
          await pending;
        } catch {
          // The idle handshake was stopped so the next one can read new credentials.
        }
      }
    }
    await this.ensureReady();
    return this.auth;
  }

  /** @param {{ cwd?: string }} [request] */
  createSession({ cwd } = {}) {
    return createSession(this, cwd);
  }

  /** @param {{ cwd?: string, sessionId?: string }} [request] */
  resumeSession(request = {}) {
    return resumeSession(this, request);
  }

  /** @param {{ sessionId: string, text: string }} prompt */
  async send({ sessionId, text }) {
    this.assertUsable();
    if (!text?.trim()) throw new Error("send requires text");
    if (this.disconnected || this.connection.dead) throw new Error(NOT_RUNNING);
    if (sessionId !== this.sessionId) throw new Error("send sessionId does not match the open Cursor session");
    if (this.busy) throw new Error("Cursor steering is not verified. Queue the instruction instead of sending it mid-turn.");
    return runTurn(this, { sessionId, text });
  }

  /** @param {string} sessionId */
  cancel(sessionId) {
    this.assertUsable();
    if (!this.sessionId && this.sessionReservation) {
      this.cancelRequested = true;
      return;
    }
    if (this.disconnected || this.connection.dead) throw new Error(NOT_RUNNING);
    if (sessionId !== this.sessionId) throw new Error("cancel sessionId does not match the open Cursor session");
    this.cancelRequested = true;
    // ACP: the client MUST answer every pending permission request with "cancelled".
    settleAllPermissions(this, Settle.STOPPED);
    this.connection.notify(Method.SESSION_CANCEL, { sessionId });
  }

  async dispose() {
    if (this.disposed) return;
    // Answer waiting requests while this process can still receive the answer.
    settleAllPermissions(this, Settle.CLOSED);
    this.disposed = true;
    // Iterators finish once they have read what is buffered, as soon as this is set.
    this.stream.closed = true;
    this.generation += 1;
    this.ready = null;
    const sessionId = this.sessionId;
    await this.connection.dispose();
    this.busy = false;
    this.phase = Phase.IDLE;
    this.sessionId = "";
    this.sessionReservation = 0;
    this.observedTools.clear();
    this.emit({ type: ProviderEvent.PROVIDER_DISCONNECTED, sessionId });
    this.stream.wake();
  }

  /** @param {string | undefined} cwd */
  bindCwd(cwd) {
    const next = resolve(cwd ?? this.cwd);
    if (this.connection.running && resolve(this.connection.cwd) !== next) {
      throw new Error("Cursor ACP process is already bound to a different working directory.");
    }
    this.cwd = next;
    this.connection.cwd = next;
  }

  assertUsable() {
    if (this.disposed) throw new Error("Cursor adapter is disposed");
  }

  reserveSessionSlot() {
    this.assertUsable();
    if (this.sessionId || this.sessionReservation) throw new Error("A write-capable Cursor session is already open for this adapter.");
    this.cancelRequested = false;
    this.reservationSerial += 1;
    this.sessionReservation = this.reservationSerial;
    return this.sessionReservation;
  }

  /** @param {number} token */
  releaseSessionSlot(token) {
    if (this.sessionReservation === token) this.sessionReservation = 0;
  }

  /** @param {number} token @param {string} message */
  assertReservation(token, message) {
    if (this.cancelRequested || this.sessionReservation !== token) throw new Error(message);
  }

  /** @param {string} sessionId */
  abandonCreatedSession(sessionId) {
    if (!sessionId || !this.connection.running) return;
    try {
      this.connection.notify(Method.SESSION_CANCEL, { sessionId });
    } catch {
      // The process can exit before the new session id is stored.
    }
  }

  /** @param {number} generation @param {string} action */
  assertGeneration(generation, action) {
    if (this.generation !== generation) throw transportFailure(new Error(`Cursor ACP process ended during ${action}`));
  }

  async ensureReady() {
    this.assertUsable();
    if (this.connection.dead) this.connection.reset();
    if (!this.ready) {
      const generation = this.generation;
      /** @type {Promise<void>} */
      const pending = handshake(this).then(
        () => {
          this.assertGeneration(generation, "initialization");
          this.disconnected = false;
        },
        (error) => {
          if (this.generation === generation && this.ready === pending) this.ready = null;
          throw error;
        },
      );
      this.ready = pending;
    }
    await this.ready;
  }

  /** @param {unknown} error */
  onUnexpectedExit(error) {
    if (this.disposed) return;
    const sessionId = this.sessionId;
    this.generation += 1;
    this.ready = null;
    this.busy = false;
    this.phase = Phase.IDLE;
    this.disconnected = true;
    this.sessionId = "";
    this.observedTools.clear();
    // The process is gone, so its requests can neither be answered nor carried out.
    settleAllPermissions(this, Settle.DISCONNECTED);
    const message = error instanceof Error ? error.message : undefined;
    this.emit({ type: ProviderEvent.PROVIDER_DISCONNECTED, sessionId, message: message ?? "agent acp exited" });
  }

  /** Answer every waiting request, for one reason (adapter-permissions.mjs). @param {import("./adapter-permissions.mjs").SettleReason} reason */
  settleAllPermissions(reason) {
    settleAllPermissions(this, reason);
  }

  /** A person's answer to one held request (adapter-permissions.mjs). @param {{ requestId?: unknown, decision?: unknown, fingerprint?: unknown }} [answer] */
  answerPermission(answer = {}) {
    return answerPermission(this, answer);
  }
}
