// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { PERMISSION_TIMEOUT_MS, answerableRequest, requestFingerprint } from "./approvals.mjs";
import { AcpConnection } from "./connection.mjs";
import { capabilitiesFromAgent, mapSessionUpdate } from "./events.mjs";
import { decidePermission, rememberToolCall } from "./permissions.mjs";
import { normalizeSessionListResult, sessionListParams } from "./session-list.mjs";

const MAX_BUFFERED_EVENTS = 200;

export const PROMPT_STALL_MESSAGE =
  "The Cursor turn stalled. No new session events arrived. The session is still open. Cancel to stop the turn.";

const CLIENT_INFO = {
  name: "deskpet-cursor-adapter",
  title: "DeskPet Cursor adapter",
  version: "0.1.0",
};

export class CursorAdapter {
  constructor(options = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.timeoutMs = options.timeoutMs ?? 180_000;
    this.connection = new AcpConnection({
      cwd: this.cwd,
      spawnImpl: options.spawnImpl,
      timeoutMs: this.timeoutMs,
      onUnexpectedExit: (error) => this.onUnexpectedExit(error),
      ...(options.stopTimings ? { stopTimings: options.stopTimings } : {}),
    });
    this.capabilities = capabilitiesFromAgent(null);
    this.auth = { authenticated: false, method: null };
    this.sessionId = "";
    this.recoverableSessionId = "";
    this.sessionReservation = 0;
    this.reservationSerial = 0;
    this.busy = false;
    this.cancelRequested = false;
    this.phase = "idle";
    this.ready = null;
    this.generation = 0;
    this.disconnected = false;
    this.listeners = new Set();
    this.eventBuffer = [];
    this.bufferStart = 0;
    this.eventWaiters = [];
    this.observedTools = new Map();
    /**
     * Issue #19: requests a person may answer, by DeskPet's own request id. Off unless the caller
     * asks for it; without it every permission takes the automatic rejection path, as before.
     */
    this.interactivePermissions = options.interactivePermissions === true;
    this.permissionTimeoutMs = Number.isFinite(options.permissionTimeoutMs) ? options.permissionTimeoutMs : PERMISSION_TIMEOUT_MS;
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.pendingPermissions = new Map();
    this.disposed = false;
    this.events = {
      [Symbol.asyncIterator]: () => this.iterateEvents(),
    };
    this.connection.on((message) => this.onAgentMessage(message));
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    this.eventBuffer.push(event);
    const overflow = this.eventBuffer.length - MAX_BUFFERED_EVENTS;
    if (overflow > 0) {
      this.eventBuffer.splice(0, overflow);
      this.bufferStart += overflow;
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Listener failures must not skip a permission response or a protocol write.
      }
    }
    const waiters = this.eventWaiters;
    this.eventWaiters = [];
    for (const waiter of waiters) waiter();
  }

  async *iterateEvents() {
    let cursor = this.bufferStart;
    while (!this.disposed || cursor < this.bufferStart + this.eventBuffer.length) {
      if (cursor < this.bufferStart) cursor = this.bufferStart;
      const index = cursor - this.bufferStart;
      if (index < this.eventBuffer.length) {
        yield this.eventBuffer[index];
        cursor += 1;
        continue;
      }
      if (this.disposed) return;
      await new Promise((resolveWait) => this.eventWaiters.push(resolveWait));
    }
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
    if (this.busy || this.phase === "load" || this.phase === "prompt" || this.sessionReservation) {
      throw new Error("Wait for the current Cursor turn or restore to finish before listing sessions.");
    }
  }

  /**
   * ACP `session/list` — capability-gated discovery only (Issue #7).
   * Never calls `session/new` or `session/load`, never reserves the write-capable slot, and
   * refuses while a turn or restore is in flight so listing cannot steal the ACP connection.
   * A stalled list soft-times out without killing the shared ACP child (a later send may own it).
   * A listed row is not a DeskPet History entry; local History remains the conversation library.
   */
  async listSessions({ cwd = null, cursor = null } = {}) {
    this.assertUsable();
    this.assertIdleForSessionList();
    await this.ensureReady();
    // ensureReady yields even when already resolved; a send/resume may have started meanwhile.
    this.assertIdleForSessionList();
    if (this.capabilities.list !== true) {
      throw new Error("session/list is not advertised. Refusing to invent provider history.");
    }
    if (this.auth.authenticated !== true) {
      throw new Error(this.auth.reason || "Cursor login is required before listing provider sessions.");
    }
    const params = sessionListParams({ cwd, cursor });
    const generation = this.generation;
    // Soft timeout: reject a stalled list without killing the shared ACP child. A send/resume
    // may start after list was dispatched while idle; hard-killing would abort that turn.
    const result = await this.connection.request("session/list", params, this.timeoutMs, {
      terminateOnTimeout: false,
    });
    this.assertGeneration(generation, "session list");
    return normalizeSessionListResult(result);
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

  async createSession({ cwd } = {}) {
    const reservation = this.reserveSessionSlot();
    const generation = this.generation;
    try {
      this.bindCwd(cwd);
      await this.ensureReady();
      this.assertGeneration(generation, "session creation");
      this.assertReservation(reservation, "Cursor session creation was cancelled.");
      const result = await this.connection.request("session/new", { cwd: this.cwd, mcpServers: [] });
      this.assertGeneration(generation, "session creation");
      if (this.cancelRequested || this.sessionReservation !== reservation) {
        this.abandonCreatedSession(result?.sessionId);
        throw new Error("Cursor session creation was cancelled.");
      }
      if (!result?.sessionId) throw new Error("session/new did not return a sessionId");
      this.observedTools.clear();
      this.sessionId = result.sessionId;
      this.recoverableSessionId = result.sessionId;
      return { sessionId: this.sessionId };
    } finally {
      this.releaseSessionSlot(reservation);
    }
  }

  async resumeSession({ cwd, sessionId } = {}) {
    this.assertUsable();
    if (!sessionId) throw new Error("resumeSession requires a sessionId");
    const reservation = this.reserveSessionSlot();
    const generation = this.generation;
    try {
      this.bindCwd(cwd);
      await this.ensureReady();
      this.assertGeneration(generation, "session resume");
      this.assertReservation(reservation, "Cursor session resume was cancelled.");
      if (this.capabilities.resume !== true) {
        throw new Error("session/load is not advertised. Refusing to fake resume.");
      }
      this.phase = "load";
      await this.connection.request("session/load", {
        cwd: this.cwd,
        mcpServers: [],
        sessionId,
      });
      this.assertGeneration(generation, "session resume");
      this.assertReservation(reservation, "Cursor session resume was cancelled.");
      if (this.cancelRequested) throw new Error("Cursor session resume was cancelled.");
      this.observedTools.clear();
      this.sessionId = sessionId;
      this.recoverableSessionId = sessionId;
      return { sessionId };
    } finally {
      if (this.generation === generation) this.phase = "idle";
      this.releaseSessionSlot(reservation);
    }
  }

  async send({ sessionId, text }) {
    this.assertUsable();
    if (!text?.trim()) throw new Error("send requires text");
    if (this.disconnected || this.connection.dead) throw new Error("Cursor ACP process is not running");
    if (sessionId !== this.sessionId) throw new Error("send sessionId does not match the open Cursor session");
    if (this.busy) {
      throw new Error("Cursor steering is not verified. Queue the instruction instead of sending it mid-turn.");
    }
    const generation = this.generation;
    this.busy = true;
    this.cancelRequested = false;
    this.phase = "prompt";
    // Tool descriptions belong to the turn that sent them. A permission in this turn can only
    // name a command described in this turn, even if Cursor reuses a toolCallId (Codex on #46).
    this.observedTools.clear();
    this.emit({ type: "run_started", sessionId });
    try {
      const result = await this.connection.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      }, this.timeoutMs, {
        idle: true,
        onIdle: () => {
          if (this.generation !== generation || !this.busy) return true;
          // Cursor is waiting for a person to answer, not stalled.
          if (this.pendingPermissions.size > 0) return false;
          this.emit({ type: "run_stalled", sessionId, message: PROMPT_STALL_MESSAGE });
          return true;
        },
      });
      this.assertGeneration(generation, "prompt");
      // A request still open when the turn is over is answered before the turn's final event, so
      // its decision never lands after (and undoes) "completed" or "cancelled" (Codex review on #46).
      this.settleAllPermissions("ended");
      const stopReason = result?.stopReason ?? "";
      if (stopReason === "cancelled") {
        this.emit({ type: "run_cancelled", sessionId, stopReason });
      } else if (stopReason === "end_turn") {
        this.emit({ type: "run_completed", sessionId, stopReason });
      } else {
        this.emit({ type: "run_failed", sessionId, stopReason, message: `Unexpected stopReason ${stopReason || "missing"}` });
      }
      return { stopReason };
    } catch (error) {
      this.settleAllPermissions("ended");
      this.emit({ type: "run_failed", sessionId, message: error.message });
      error.reported = true;
      throw error;
    } finally {
      // Nothing should be left by now; this only guarantees no request outlives its turn.
      this.settleAllPermissions("ended");
      if (this.generation === generation) {
        this.busy = false;
        this.phase = "idle";
      }
    }
  }

  cancel(sessionId) {
    this.assertUsable();
    if (!this.sessionId && this.sessionReservation) {
      this.cancelRequested = true;
      return;
    }
    if (this.disconnected || this.connection.dead) throw new Error("Cursor ACP process is not running");
    if (sessionId !== this.sessionId) throw new Error("cancel sessionId does not match the open Cursor session");
    this.cancelRequested = true;
    // ACP: the client MUST answer every pending permission request with "cancelled".
    this.settleAllPermissions("stopped");
    this.connection.notify("session/cancel", { sessionId });
  }

  async dispose() {
    if (this.disposed) return;
    // Answer waiting requests while this process can still receive the answer.
    this.settleAllPermissions("closed");
    this.disposed = true;
    this.generation += 1;
    this.ready = null;
    const sessionId = this.sessionId;
    await this.connection.dispose();
    this.busy = false;
    this.phase = "idle";
    this.sessionId = "";
    this.sessionReservation = 0;
    this.observedTools.clear();
    this.emit({ type: "provider_disconnected", sessionId });
    this.wakeIterators();
  }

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
    if (this.sessionId || this.sessionReservation) {
      throw new Error("A write-capable Cursor session is already open for this adapter.");
    }
    this.cancelRequested = false;
    this.reservationSerial += 1;
    this.sessionReservation = this.reservationSerial;
    return this.sessionReservation;
  }

  releaseSessionSlot(token) {
    if (this.sessionReservation === token) this.sessionReservation = 0;
  }

  assertReservation(token, message) {
    if (this.cancelRequested || this.sessionReservation !== token) {
      throw new Error(message);
    }
  }

  abandonCreatedSession(sessionId) {
    if (!sessionId || !this.connection.running) return;
    try {
      this.connection.notify("session/cancel", { sessionId });
    } catch {
      // The process can exit before the new session id is stored.
    }
  }

  assertGeneration(generation, action) {
    if (this.generation !== generation) {
      const error = new Error(`Cursor ACP process ended during ${action}`);
      error.transportError = true;
      throw error;
    }
  }

  async ensureReady() {
    this.assertUsable();
    if (this.connection.dead) this.connection.reset();
    if (!this.ready) {
      const generation = this.generation;
      const pending = this.handshake().then(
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

  async handshake() {
    const result = await this.connection.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: CLIENT_INFO,
    }, Math.min(this.timeoutMs, 60_000));
    if (result?.protocolVersion !== 1) {
      throw new Error(`Agent selected protocolVersion ${result?.protocolVersion}; this adapter supports protocolVersion 1 only`);
    }
    this.capabilities = capabilitiesFromAgent(result.agentCapabilities);
    this.auth = await this.authenticate(result.authMethods ?? []);
  }

  async authenticate(authMethods) {
    const method = authMethods.find((entry) => entry?.id === "cursor_login");
    if (!method) return { authenticated: false, method: null };
    if (method.type === "terminal") {
      return { authenticated: false, method: "cursor_login", reason: "terminal-login-required" };
    }
    try {
      await this.connection.request("authenticate", { methodId: "cursor_login" }, 60_000);
      return { authenticated: true, method: "cursor_login" };
    } catch (error) {
      // Only the agent rejecting the login means "not signed in". A process that
      // exited or a request that timed out is a connection failure.
      if (error?.rpcError !== true) throw error;
      return { authenticated: false, method: "cursor_login", reason: error.message };
    }
  }

  onUnexpectedExit(error) {
    if (this.disposed) return;
    const sessionId = this.sessionId;
    this.generation += 1;
    this.ready = null;
    this.busy = false;
    this.phase = "idle";
    this.disconnected = true;
    this.sessionId = "";
    this.observedTools.clear();
    // The process is gone, so its requests can neither be answered nor carried out.
    this.settleAllPermissions("disconnected");
    this.emit({
      type: "provider_disconnected",
      sessionId,
      message: error?.message ?? "agent acp exited",
    });
  }

  onAgentMessage(message) {
    if (this.busy && message?.method && this.connection.noteActivity()) {
      this.emit({ type: "run_resumed", sessionId: this.sessionId });
    }
    if (message.method === "session/update") {
      // Only the open session's tool calls can describe a permission in it (Codex on #46).
      if (this.sessionId && message.params?.sessionId === this.sessionId) {
        rememberToolCall(this.observedTools, message.params?.update);
      }
      this.emit(mapSessionUpdate(message.params ?? {}, this.phase));
      return;
    }
    if (message.method === "session/request_permission") {
      this.onPermission(message);
      return;
    }
    if (message.method === "cursor/ask_question" && message.id != null) {
      this.connection.respond(message.id, {
        outcome: { outcome: "skipped", reason: "DeskPet does not answer interactive questions" },
      });
      return;
    }
    if (message.method === "cursor/create_plan" && message.id != null) {
      this.connection.respond(message.id, {
        outcome: { outcome: "rejected", reason: "DeskPet does not accept plans" },
      });
      return;
    }
    if (
      (message.method === "cursor/update_todos" || message.method === "cursor/task" || message.method === "cursor/generate_image")
      && message.id == null
    ) {
      return;
    }
    if (message.id != null) {
      this.connection.respondError(message.id, -32601, `Cursor adapter does not handle ${message.method}`);
    }
  }

  onPermission(message) {
    if (message.id == null) return;
    const params = message.params ?? {};
    const toolCallId = params.toolCall?.toolCallId;
    const observed = typeof toolCallId === "string" ? this.observedTools.get(toolCallId) : undefined;
    let reason = "";
    // Never authorize a tool while session/load is replaying history (Issue #7 phase 3).
    const restoring = this.phase === "load";
    if (this.interactivePermissions && !this.cancelRequested && !this.disposed && !restoring) {
      const request = answerableRequest(params, observed, {
        session: this.sessionId,
        busy: this.busy,
        pending: this.pendingPermissions.size,
      });
      if (request.ok) {
        this.holdPermission(message.id, request, params.toolCall?.title);
        return;
      }
      reason = request.reason;
    }
    const decision = decidePermission(params, {
      cancelRequested: this.cancelRequested || restoring,
    });
    const sessionId = params.sessionId ?? this.sessionId;
    try {
      this.connection.respond(message.id, { outcome: decision.outcome });
    } catch (error) {
      this.emit({ type: "run_failed", sessionId, message: error.message });
      return;
    }
    this.emit({
      type: "permission_requested",
      sessionId,
      decision: decision.decision,
      title: params.toolCall?.title ?? "",
      kind: params.toolCall?.kind ?? "",
      ...(reason ? { reason } : {}),
    });
    this.emit({
      type: "permission_decided",
      sessionId,
      decision: decision.decision,
      ...(reason ? { reason } : {}),
      pending: this.pendingPermissions.size,
    });
    if (decision.alsoCancel && this.sessionId) {
      try {
        this.cancel(this.sessionId);
      } catch {
        // The permission was already cancelled. A dead process cannot be cancelled again.
      }
    }
  }

  /**
   * Keep a request open for a person (Issue #19). Nothing is answered here: the request waits
   * for `answerPermission`, its expiry, Stop, the end of the turn, a disconnect, or `dispose`,
   * and whichever comes first answers it, once.
   */
  holdPermission(rpcId, request, title) {
    const requestId = randomUUID();
    const sessionId = this.sessionId;
    const entry = {
      requestId,
      rpcId,
      generation: this.generation,
      sessionId,
      toolCallId: request.toolCallId,
      command: request.command,
      details: request.details,
      serialized: request.serialized,
      allowOptionId: request.allowOptionId,
      rejectOptionId: request.rejectOptionId,
      fingerprint: requestFingerprint({ requestId, sessionId, toolCallId: request.toolCallId, serialized: request.serialized }),
      timer: null,
    };
    entry.timer = this.setTimer(() => this.settlePermission(requestId, "expired"), this.permissionTimeoutMs);
    entry.timer?.unref?.();
    this.pendingPermissions.set(requestId, entry);
    this.emit({
      type: "permission_requested",
      sessionId,
      interactive: true,
      requestId,
      kind: "execute",
      title: typeof title === "string" ? title : "",
      command: entry.command,
      details: entry.details.map(([name, text]) => [name, text]),
      fingerprint: entry.fingerprint,
      timeoutMs: this.permissionTimeoutMs,
      pending: this.pendingPermissions.size,
    });
  }

  /**
   * A person's answer to one held request. Allow once is sent only when the request is still
   * waiting, belongs to this process and session, the fingerprint is the one that was shown, and
   * the tool call still has exactly the structured input that was shown. Anything else answers
   * nothing, or denies. Each request is answered at most once.
   */
  answerPermission({ requestId, decision, fingerprint } = {}) {
    if (this.disposed) return { ok: false, reason: "closed" };
    const entry = typeof requestId === "string" ? this.pendingPermissions.get(requestId) : undefined;
    if (!entry) return { ok: false, reason: "unknown" };
    if (entry.generation !== this.generation || entry.sessionId !== this.sessionId || this.disconnected || this.connection.dead) {
      return this.settlePermission(requestId, "disconnected");
    }
    if (decision !== "allow") return this.settlePermission(requestId, "denied");
    if (fingerprint !== entry.fingerprint) return this.settlePermission(requestId, "changed");
    const observed = this.observedTools.get(entry.toolCallId);
    if (!observed || observed.conflict || observed.kind !== "execute" || observed.serialized !== entry.serialized) {
      return this.settlePermission(requestId, "changed");
    }
    return this.settlePermission(requestId, "allowed");
  }

  /** Answer every request that is waiting, for one reason (Stop, end of turn, put away, quit). */
  settleAllPermissions(reason) {
    for (const requestId of [...this.pendingPermissions.keys()]) this.settlePermission(requestId, reason);
  }

  /**
   * Answer one held request and forget it. The entry is removed before anything is written, so
   * no second answer can follow. Stop and closing answer "cancelled" (ACP's rule for a cancelled
   * turn); a lost process answers nothing; everything else that is not "allowed" selects
   * reject-once.
   */
  settlePermission(requestId, reason) {
    const entry = this.pendingPermissions.get(requestId);
    if (!entry) return { ok: false, reason: "unknown" };
    this.pendingPermissions.delete(requestId);
    this.clearTimer(entry.timer);
    const allow = reason === "allowed";
    let outcome = null;
    if (reason === "stopped" || reason === "closed" || reason === "ended") outcome = { outcome: "cancelled" };
    else if (reason !== "disconnected") outcome = { outcome: "selected", optionId: allow ? entry.allowOptionId : entry.rejectOptionId };
    let delivered = false;
    if (outcome && entry.generation === this.generation) {
      try {
        this.connection.respond(entry.rpcId, { outcome });
        delivered = true;
      } catch {
        // The process is gone; it cannot run what was never approved.
      }
    }
    const decision = allow && delivered ? "allow-once" : outcome?.outcome === "cancelled" ? "cancelled" : "reject";
    const finalReason = allow && !delivered ? "disconnected" : reason;
    this.emit({
      type: "permission_decided",
      sessionId: entry.sessionId,
      interactive: true,
      requestId,
      decision,
      reason: finalReason,
      command: entry.command,
      pending: this.pendingPermissions.size,
    });
    return { ok: allow ? delivered : true, decision, reason: finalReason };
  }

  wakeIterators() {
    const waiters = this.eventWaiters;
    this.eventWaiters = [];
    for (const waiter of waiters) waiter();
  }
}
