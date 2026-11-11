// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { EventEmitter } from "node:events";

/** How long a kill request may wait for the guard's exit report before DeskPet acts itself. */
export const GUARD_CONTROL_MS = 2_000;
/** How long a guard may outlive its reported agent exit before DeskPet ends the guard. */
export const GUARD_LINGER_MS = 2_000;

function transport(message, extra = {}) {
  const error = new Error(message);
  error.transportError = true;
  return Object.assign(error, extra);
}

/**
 * DeskPet's handle on one guarded `agent acp` (Issue #52). It looks like the `ChildProcess`
 * `AcpConnection` already drives (stdin, stdout, stderr, pid, kill, "exit", "error"), so every
 * existing termination path keeps its shape, but two rules change underneath:
 *
 * 1. `kill()` never terminates the guard while its agent may still be running. It asks the guard
 *    to end the agent. If the guard does not report that exit in time, or is already gone, DeskPet
 *    ends the agent itself through `terminateAgent` (identity-verified, by recorded PID). The guard
 *    process is terminated only once the agent's exit is confirmed.
 * 2. "exit" is emitted only once the agent's exit is confirmed (the guard's report, or a verified
 *    termination) and the guard has exited. A guard that exits without reporting is not an agent
 *    exit: it is reported as "error" (connection lost), and DeskPet then ends the agent itself. If
 *    that cannot be confirmed, no "exit" is emitted, `exitCode` stays null and `unresolved` is set,
 *    so the SessionManager keeps the process tracked and the ledger keeps its record.
 *
 * Startup is two-phase (agent-guard.mjs): the guard starts nothing until `start(token)`, which the
 * owner sends only after the guard is durably recorded, and relays no stdin until `open()`, which
 * the owner sends only after the agent's PID is durably recorded. Before `start`, no agent can
 * exist, so stopping the guard itself is safe and a guard exit is a confirmed end.
 *
 * `pid` is the guard's PID (null if the guard never started). `agent` is `{ pid, at }` once the
 * guard reported it.
 */
export class GuardedProcess extends EventEmitter {
  constructor({
    guard,
    terminateAgent,
    hooks = {},
    now = Date.now,
    controlMs = GUARD_CONTROL_MS,
    lingerMs = GUARD_LINGER_MS,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  }) {
    super();
    this.guard = guard;
    this.pid = guard.pid ?? null;
    this.stdin = guard.stdin;
    this.stdout = guard.stdout;
    this.stderr = guard.stderr;
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.agent = null;
    this.agentExit = null;
    this.guardExited = false;
    this.settled = false;
    this.unresolved = false;
    this.terminateAgent = terminateAgent;
    this.hooks = hooks;
    this.now = now;
    this.controlMs = controlMs;
    this.lingerMs = lingerMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.controlTimer = null;
    this.lingerTimer = null;
    this.fallbackRun = null;
    this.guardRss = null;
    /** Whether `start` was sent, and when: no agent can exist before it. */
    this.authorized = false;
    this.authorizedAt = null;
    /** When the guard's exit was observed; its PID was still ours until then (handle held). */
    this.guardExitAt = null;
    this.opened = false;

    guard.on("message", (message) => this.onMessage(message));
    guard.on("error", (error) => this.onGuardError(error));
    guard.once("exit", () => this.onGuardExit());
  }

  /** Only emit "error" when someone listens; an unheard error must not crash DeskPet. */
  emitError(error) {
    if (this.listenerCount("error") > 0) this.emit("error", error);
  }

  onMessage(message) {
    if (!message || typeof message !== "object" || this.settled) return;
    if (message.t === "spawned") {
      if (this.agent || !Number.isSafeInteger(message.pid) || message.pid <= 0) return;
      this.agent = { pid: message.pid, at: this.now() };
      if (Number.isFinite(message.rss)) this.guardRss = message.rss;
      try {
        this.hooks.agent?.(this.agent);
      } catch {
        // Recording failures are reported by the owner through `fail`.
      }
      return;
    }
    if (message.t === "exit") {
      this.markAgentExit({
        code: Number.isSafeInteger(message.code) ? message.code : null,
        signal: typeof message.signal === "string" ? message.signal : null,
      });
      return;
    }
    if (message.t === "spawn-error") {
      const code = typeof message.code === "string" ? message.code : "spawn-failed";
      this.emitError(transport("Cursor CLI could not be launched", { code }));
      this.markAgentExit({ code: null, signal: null });
    }
  }

  onGuardError(error) {
    if (this.pid != null) return;
    // The guard never started, so neither did an agent.
    this.agentExit ??= { code: null, signal: null };
    this.emitError(transport(error?.message || "agent guard could not start", { code: error?.code }));
  }

  onGuardExit() {
    this.guardExited = true;
    // Taken before anything awaits: until this 'exit', this process held the guard's handle, so no
    // other process could have the guard's PID; any child of that PID created up to now is its.
    this.guardExitAt = this.now();
    if (this.lingerTimer) this.clearTimer(this.lingerTimer);
    this.lingerTimer = null;
    // Never authorized: the guard cannot have started an agent.
    if (!this.authorized) this.agentExit ??= { code: null, signal: null };
    if (this.agentExit || this.pid == null) {
      this.agentExit ??= { code: null, signal: null };
      this.settle();
      return;
    }
    // The guard is gone and did not report its agent's exit: the agent may still be running.
    this.emitError(transport("agent guard exited before its agent"));
    void this.fallback();
  }

  markAgentExit(exit) {
    if (this.agentExit) return;
    this.agentExit = exit;
    if (this.controlTimer) this.clearTimer(this.controlTimer);
    this.controlTimer = null;
    if (this.guardExited || this.pid == null) {
      this.settle();
      return;
    }
    // The guard exits right after reporting; end it if it does not (safe: its agent is gone).
    this.lingerTimer = this.setTimer(() => {
      this.lingerTimer = null;
      this.killGuard();
    }, this.lingerMs);
  }

  /**
   * Terminate the guard process itself. Only ever called once the agent's exit is confirmed, or
   * before the guard was authorized to start one.
   */
  killGuard() {
    if (this.guardExited || this.pid == null) return;
    if (!this.agentExit && this.authorized) return;
    try {
      this.guard.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }

  settle() {
    if (this.settled) return;
    this.settled = true;
    this.unresolved = false;
    if (this.controlTimer) this.clearTimer(this.controlTimer);
    if (this.lingerTimer) this.clearTimer(this.lingerTimer);
    this.controlTimer = null;
    this.lingerTimer = null;
    const { code, signal } = this.agentExit ?? {};
    this.exitCode = Number.isSafeInteger(code) ? code : null;
    this.signalCode = typeof signal === "string" ? signal : null;
    try {
      this.hooks.settled?.();
    } catch {
      // Ledger cleanup failures are logged by the owner.
    }
    this.emit("exit", this.exitCode, this.signalCode);
  }

  /**
   * End the agent: through the guard when it can still be asked, otherwise (or if it does not
   * answer within `controlMs`) by DeskPet's verified fallback. Repeated calls share the attempt.
   */
  kill(signal = "SIGTERM") {
    if (this.settled) return false;
    this.killed = true;
    if (!this.authorized) {
      // No agent can exist: end the waiting guard itself, and never authorize it now.
      this.agentExit ??= { code: null, signal: null };
      this.killGuard();
      return true;
    }
    if (this.agentExit) {
      this.killGuard();
      return true;
    }
    if (!this.guardExited && this.guard.connected) {
      let sent = true;
      try {
        this.guard.send({ t: "kill", signal: signal === "SIGKILL" ? "SIGKILL" : "SIGTERM" }, (error) => {
          if (error) void this.fallback();
        });
      } catch {
        sent = false;
      }
      if (!sent) {
        void this.fallback();
        return true;
      }
      if (!this.controlTimer) {
        this.controlTimer = this.setTimer(() => {
          this.controlTimer = null;
          if (!this.agentExit) void this.fallback();
        }, this.controlMs);
      }
      return true;
    }
    void this.fallback();
    return true;
  }

  /**
   * DeskPet ends the agent itself (identity-verified, see `terminateVerified`). Only a confirmed
   * result counts as the agent's exit; then the guard, if still running, is ended too. Otherwise
   * the process stays unresolved and a later `kill()` tries again.
   */
  fallback() {
    if (this.settled || this.agentExit) return Promise.resolve();
    if (this.fallbackRun) return this.fallbackRun;
    const run = (async () => {
      let outcome = "unconfirmed";
      try {
        outcome = await this.terminateAgent(this.agent, {
          authorizedAt: this.authorizedAt,
          guardExitAt: this.guardExited ? this.guardExitAt : null,
        });
      } catch {
        outcome = "unconfirmed";
      }
      if (this.agentExit || this.settled) return;
      if (outcome === "gone") {
        this.markAgentExit({ code: null, signal: "SIGKILL" });
        this.killGuard();
        return;
      }
      this.unresolved = true;
      try {
        this.hooks.unresolved?.();
      } catch {
        // Logging only.
      }
    })().finally(() => {
      if (this.fallbackRun === run) this.fallbackRun = null;
    });
    this.fallbackRun = run;
    return run;
  }

  /**
   * Authorize the guard to start its agent. The owner calls this only once the guard is durably
   * recorded. Returns whether the request was sent; a guard that was not authorized starts nothing.
   */
  start(token) {
    if (this.authorized || this.settled || this.killed || this.guardExited || !this.guard.connected) return false;
    // Taken before the request leaves, so it is never later than the agent's creation.
    const at = this.now();
    try {
      this.guard.send({ t: "start", token });
    } catch {
      return false;
    }
    this.authorized = true;
    this.authorizedAt = at;
    return true;
  }

  /**
   * Let DeskPet's stdin through to the agent. The owner calls this only once the agent's PID is
   * durably recorded, so an agent that was never recorded never received a request.
   */
  open() {
    if (this.opened || !this.authorized || this.settled || this.guardExited || !this.guard.connected) return false;
    try {
      this.guard.send({ t: "open" });
    } catch {
      return false;
    }
    this.opened = true;
    return true;
  }

  /** The owner could not record this process: stop it and report the start as failed. */
  fail(error) {
    queueMicrotask(() => {
      this.emitError(transport(error?.message || "DeskPet could not record the Cursor process"));
      this.kill("SIGKILL");
    });
  }
}
