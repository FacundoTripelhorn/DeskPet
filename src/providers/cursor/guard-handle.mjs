/**
 * The lifecycle half of `GuardedProcess` (guarded-process.mjs): the guard's reports, its exit, and
 * ending the agent, through the guard or by DeskPet's verified fallback. The startup handshake
 * lives in the subclass.
 */
import { EventEmitter } from "node:events";
import { GuardMessage, KillSignal, killSignal, parseGuardReport, transportError } from "./guard-protocol.mjs";
import { Termination } from "./process-identity.mjs";

/** How long a kill request may wait for the guard's exit report before DeskPet acts itself. */
export const GUARD_CONTROL_MS = 2_000;
/** How long a guard may outlive its reported agent exit before DeskPet ends the guard. */
export const GUARD_LINGER_MS = 2_000;

/**
 * @typedef {import("./guard-protocol.mjs").AgentRecord} AgentRecord
 * @typedef {import("./guard-protocol.mjs").AgentExit} AgentExit
 * @typedef {import("./guard-protocol.mjs").GuardedProcessOptions} GuardedProcessOptions
 * @typedef {import("./guard-protocol.mjs").Timer} Timer
 */

/** The outcome of `terminateAgent` that confirms the agent is gone. */
/** @type {AgentExit} */
const UNKNOWN_EXIT = Object.freeze({ code: null, signal: null });

/** DeskPet's handle on one agent guard, without the startup handshake. */
export class GuardHandle extends EventEmitter {
  /** @type {number | null} */ exitCode = null;
  /** @type {string | null} */ signalCode = null;
  killed = false;
  /** @type {AgentRecord | null} */ agent = null;
  /** @type {AgentExit | null} */ agentExit = null;
  guardExited = false;
  settled = false;
  unresolved = false;
  /** @type {Timer | null} */ controlTimer = null;
  /** @type {Timer | null} */ lingerTimer = null;
  /** @type {Promise<void> | null} */ fallbackRun = null;
  /** @type {number | null} */ guardRss = null;
  /** Whether `start` was sent, and when: no agent can exist before it. */
  authorized = false;
  /** @type {number | null} */ authorizedAt = null;
  /** @type {number | null} When the guard's exit was observed; its PID was still ours until then (handle held). */
  guardExitAt = null;
  opened = false;

  /** @param {GuardedProcessOptions} options */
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
    this.terminateAgent = terminateAgent;
    this.hooks = hooks;
    this.now = now;
    this.controlMs = controlMs;
    this.lingerMs = lingerMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;

    guard.on("message", (message) => this.onMessage(message));
    guard.on("error", (error) => this.onGuardError(error));
    guard.once("exit", () => this.onGuardExit());
  }

  /**
   * Only emit "error" when someone listens; an unheard error must not crash DeskPet.
   * @param {Error} error
   */
  emitError(error) {
    if (this.listenerCount("error") > 0) this.emit("error", error);
  }

  /** @param {unknown} raw */
  onMessage(raw) {
    const message = parseGuardReport(raw);
    if (!message || this.settled) return;
    if (message.t === GuardMessage.SPAWNED) {
      if (this.agent) return;
      this.agent = { pid: message.pid, at: this.now() };
      if (message.rss !== null) this.guardRss = message.rss;
      try {
        this.hooks.agent?.(this.agent);
      } catch {
        // Recording failures are reported by the owner through `fail`.
      }
      return;
    }
    if (message.t === GuardMessage.EXIT) {
      this.markAgentExit({ code: message.code, signal: message.signal });
      return;
    }
    this.emitError(transportError("Cursor CLI could not be launched", { code: message.code }));
    this.markAgentExit(UNKNOWN_EXIT);
  }

  /** @param {NodeJS.ErrnoException | undefined} error */
  onGuardError(error) {
    if (this.pid != null) return;
    // The guard never started, so neither did an agent.
    this.agentExit ??= UNKNOWN_EXIT;
    this.emitError(transportError(error?.message || "agent guard could not start", { code: error?.code }));
  }

  onGuardExit() {
    this.guardExited = true;
    // Taken before anything awaits: until this 'exit', this process held the guard's handle, so no
    // other process could have the guard's PID; any child of that PID created up to now is its.
    this.guardExitAt = this.now();
    if (this.lingerTimer) this.clearTimer(this.lingerTimer);
    this.lingerTimer = null;
    // Never authorized: the guard cannot have started an agent.
    if (!this.authorized) this.agentExit ??= UNKNOWN_EXIT;
    if (this.agentExit || this.pid == null) {
      this.agentExit ??= UNKNOWN_EXIT;
      this.settle();
      return;
    }
    // The guard is gone and did not report its agent's exit: the agent may still be running.
    this.emitError(transportError("agent guard exited before its agent"));
    void this.fallback();
  }

  /** @param {AgentExit} exit */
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
      this.guard.kill(KillSignal.KILL);
    } catch {
      // Already gone.
    }
  }

  /** Stop the kill-request and linger timers. */
  clearTimers() {
    if (this.controlTimer) this.clearTimer(this.controlTimer);
    if (this.lingerTimer) this.clearTimer(this.lingerTimer);
    this.controlTimer = null;
    this.lingerTimer = null;
  }

  settle() {
    if (this.settled) return;
    this.settled = true;
    this.unresolved = false;
    this.clearTimers();
    const { code, signal } = this.agentExit ?? UNKNOWN_EXIT;
    this.exitCode = code !== null && Number.isSafeInteger(code) ? code : null;
    this.signalCode = signal;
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
   * @param {string} [signal]
   * @returns {boolean}
   */
  kill(signal = KillSignal.TERM) {
    if (this.settled) return false;
    this.killed = true;
    if (!this.authorized) {
      // No agent can exist: end the waiting guard itself, and never authorize it now.
      this.agentExit ??= UNKNOWN_EXIT;
      this.killGuard();
      return true;
    }
    if (this.agentExit) {
      this.killGuard();
      return true;
    }
    if (!this.guardExited && this.guard.connected) {
      const sent = this.sendToGuard({ t: GuardMessage.KILL, signal: killSignal(signal) }, (error) => {
        if (error) void this.fallback();
      });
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
   * @returns {Promise<void>}
   */
  fallback() {
    if (this.settled || this.agentExit) return Promise.resolve();
    if (this.fallbackRun) return this.fallbackRun;
    const run = (async () => {
      let outcome = /** @type {string} */ (Termination.UNCONFIRMED);
      try {
        outcome = await this.terminateAgent(this.agent, {
          authorizedAt: this.authorizedAt,
          guardExitAt: this.guardExited ? this.guardExitAt : null,
        });
      } catch {
        outcome = Termination.UNCONFIRMED;
      }
      if (this.agentExit || this.settled) return;
      if (outcome === Termination.GONE) {
        this.markAgentExit({ code: null, signal: KillSignal.KILL });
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
   * Send a control message; false only when the channel threw (the guard is gone). Node's own
   * false return means "queued behind a backlog", which still counts as sent.
   * @param {import("./guard-protocol.mjs").GuardCommand} message
   * @param {(error: Error | null) => void} [callback]
   */
  sendToGuard(message, callback) {
    try {
      this.guard.send(message, callback);
      return true;
    } catch {
      return false;
    }
  }

}
