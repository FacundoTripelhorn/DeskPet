import { GuardHandle } from "./guard-handle.mjs";
import { GuardMessage, KillSignal, transportError } from "./guard-protocol.mjs";

/**
 * DeskPet's handle on one guarded `agent acp`. It looks like the `ChildProcess`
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
export class GuardedProcess extends GuardHandle {
  /**
   * Authorize the guard to start its agent. The owner calls this only once the guard is durably
   * recorded. Returns whether the request was sent; a guard that was not authorized starts nothing.
   * @param {string} token
   * @returns {boolean}
   */
  start(token) {
    if (this.authorized || this.settled || this.killed || this.guardExited || !this.guard.connected) return false;
    // Taken before the request leaves, so it is never later than the agent's creation.
    const at = this.now();
    if (!this.sendToGuard({ t: GuardMessage.START, token })) return false;
    this.authorized = true;
    this.authorizedAt = at;
    return true;
  }

  /**
   * Let DeskPet's stdin through to the agent. The owner calls this only once the agent's PID is
   * durably recorded, so an agent that was never recorded never received a request.
   * @returns {boolean}
   */
  open() {
    if (this.opened || !this.authorized || this.settled || this.guardExited || !this.guard.connected) return false;
    if (!this.sendToGuard({ t: GuardMessage.OPEN })) return false;
    this.opened = true;
    return true;
  }

  /**
   * The owner could not record this process: stop it and report the start as failed.
   * @param {Error | undefined} error
   */
  fail(error) {
    queueMicrotask(() => {
      this.emitError(transportError(error?.message || "DeskPet could not record the Cursor process"));
      this.kill(KillSignal.KILL);
    });
  }
}
