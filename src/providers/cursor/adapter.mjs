import { resolve } from "node:path";
import { AcpConnection } from "./connection.mjs";
import { capabilitiesFromAgent, mapSessionUpdate } from "./events.mjs";
import { decidePermission } from "./permissions.mjs";

const CLIENT_INFO = {
  name: "deskpet-cursor-adapter",
  title: "DeskPet Cursor adapter",
  version: "0.1.0",
};

export class CursorAdapter {
  constructor(options = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.allowGitStatusOnce = options.allowGitStatusOnce === true;
    this.timeoutMs = options.timeoutMs ?? 180_000;
    this.connection = new AcpConnection({
      cwd: this.cwd,
      spawnImpl: options.spawnImpl,
      timeoutMs: this.timeoutMs,
    });
    this.capabilities = capabilitiesFromAgent(null);
    this.auth = { authenticated: false, method: null };
    this.sessionId = "";
    this.busy = false;
    this.cancelRequested = false;
    this.gitStatusUsed = false;
    this.phase = "idle";
    this.ready = null;
    this.listeners = new Set();
    this.eventBuffer = [];
    this.eventWaiters = [];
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
    for (const listener of this.listeners) listener(event);
    const waiters = this.eventWaiters;
    this.eventWaiters = [];
    for (const waiter of waiters) waiter();
  }

  async *iterateEvents() {
    let index = 0;
    while (!this.disposed || index < this.eventBuffer.length) {
      if (index < this.eventBuffer.length) {
        yield this.eventBuffer[index];
        index += 1;
        continue;
      }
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

  async createSession({ cwd } = {}) {
    if (this.sessionId) {
      throw new Error("A write-capable Cursor session is already open for this adapter.");
    }
    this.bindCwd(cwd);
    await this.ensureReady();
    const result = await this.connection.request("session/new", { cwd: this.cwd, mcpServers: [] });
    if (!result?.sessionId) throw new Error("session/new did not return a sessionId");
    this.sessionId = result.sessionId;
    return { sessionId: this.sessionId };
  }

  async resumeSession({ cwd, sessionId } = {}) {
    if (this.sessionId) {
      throw new Error("A write-capable Cursor session is already open for this adapter.");
    }
    if (!sessionId) throw new Error("resumeSession requires a sessionId");
    this.bindCwd(cwd);
    await this.ensureReady();
    if (this.capabilities.resume !== true) {
      throw new Error("session/load is not advertised. Refusing to fake resume.");
    }
    this.phase = "load";
    try {
      await this.connection.request("session/load", {
        cwd: this.cwd,
        mcpServers: [],
        sessionId,
      });
      this.sessionId = sessionId;
    } finally {
      this.phase = "idle";
    }
    return { sessionId };
  }

  async send({ sessionId, text }) {
    if (!text?.trim()) throw new Error("send requires text");
    if (sessionId !== this.sessionId) throw new Error("send sessionId does not match the open Cursor session");
    if (this.busy) {
      throw new Error("Cursor steering is not verified. Queue the instruction instead of sending it mid-turn.");
    }
    this.busy = true;
    this.cancelRequested = false;
    this.phase = "prompt";
    this.emit({ type: "run_started", sessionId });
    try {
      const result = await this.connection.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      });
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
      this.emit({ type: "run_failed", sessionId, message: error.message });
      throw error;
    } finally {
      this.busy = false;
      this.phase = "idle";
    }
  }

  cancel(sessionId) {
    if (sessionId !== this.sessionId) throw new Error("cancel sessionId does not match the open Cursor session");
    this.cancelRequested = true;
    this.connection.notify("session/cancel", { sessionId });
  }

  async dispose() {
    this.disposed = true;
    await this.connection.dispose();
    this.emit({ type: "provider_disconnected", sessionId: this.sessionId });
    const waiters = this.eventWaiters;
    this.eventWaiters = [];
    for (const waiter of waiters) waiter();
  }

  bindCwd(cwd) {
    const next = resolve(cwd ?? this.cwd);
    if (this.connection.child && resolve(this.connection.cwd) !== next) {
      throw new Error("Cursor ACP process is already bound to a different working directory.");
    }
    this.cwd = next;
    this.connection.cwd = next;
  }

  async ensureReady() {
    if (!this.ready) {
      this.ready = this.handshake().catch((error) => {
        this.ready = null;
        throw error;
      });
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
    }, 60_000);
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
      return { authenticated: false, method: "cursor_login", reason: error.message };
    }
  }

  onAgentMessage(message) {
    if (message.method === "session/update") {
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
    if (message.method === "cursor/update_todos" || message.method === "cursor/task" || message.method === "cursor/generate_image") {
      return;
    }
    if (message.id != null) {
      this.connection.respondError(message.id, -32601, `Cursor adapter does not handle ${message.method}`);
    }
  }

  onPermission(message) {
    const params = message.params ?? {};
    const decision = decidePermission(params, {
      allowGitStatusOnce: this.allowGitStatusOnce,
      gitStatusUsed: this.gitStatusUsed,
      cancelRequested: this.cancelRequested,
    });
    if (decision.decision === "allow-once") this.gitStatusUsed = true;
    this.emit({
      type: "permission_requested",
      sessionId: params.sessionId ?? this.sessionId,
      decision: decision.decision,
      title: params.toolCall?.title ?? "",
      kind: params.toolCall?.kind ?? "",
    });
    this.connection.respond(message.id, { outcome: decision.outcome });
    this.emit({
      type: "permission_decided",
      sessionId: params.sessionId ?? this.sessionId,
      decision: decision.decision,
    });
    if (decision.alsoCancel) this.cancel(this.sessionId);
  }
}
