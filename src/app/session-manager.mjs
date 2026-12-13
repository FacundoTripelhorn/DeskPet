import { resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { processGone } from "./process-gone.mjs";
import { ProcessTracker } from "./process-tracker.mjs";
import { RECOVERY_PENDING } from "./process-ownership.mjs";
import { RecoveryGate } from "./recovery-gate.mjs";
import { MAX_LIVE_SESSIONS } from "./session-limits.mjs";
import { PREVIOUS_STOPPING, Refusal, refuse, startRefusal } from "./start-refusal.mjs";
import { PROBE, liveAuth, runProbe, setupInProgress } from "./status-probe.mjs";
import { WorkspaceLocks } from "./workspace-locks.mjs";

export { CAPACITY_REACHED, MAX_LIVE_SESSIONS, capacityMessage } from "./session-limits.mjs";
export { PREVIOUS_STOPPING, RECOVERY_PENDING, processGone };


/** @typedef {import("./process-tracker.mjs").TrackedAdapter & import("./status-probe.mjs").AuthAdapter} TrackedAdapter */
/** @typedef {import("./start-refusal.mjs").ManagedRuntime<TrackedAdapter>} ManagedRuntime */
/** @typedef {ManagedRuntime | typeof PROBE} Owner */

/**
 * Owns every Cursor adapter DeskPet starts and the lifecycle of the conversations that use them
 * (`docs/design.md`, "Sessions"). It is the only code that constructs or disposes a
 * `CursorAdapter`.
 *
 * - `tracker` holds every adapter constructed and not yet confirmed gone, with its one owner (a
 *   runtime, or "probe"): runtime adapters, handshakes that failed halfway, abandoned restores,
 *   the status probe, and any adapter whose cleanup failed or whose exit was never observed.
 * - `runtimes` maps a DeskPet conversation id to the runtime holding a slot. Its size is the
 *   capacity in use. A runtime keeps its slot while it owns any tracked adapter, so a slot is
 *   freed only once its process is confirmed gone.
 *
 * It knows nothing about the panel, focus, previews or the tray.
 */
export class SessionManager {
  /**
   * @param {object} [options]
   * @param {(cwd: string) => TrackedAdapter} [options.createAdapter] adapter factory
   * @param {number} [options.maxLiveSessions] defaults to `MAX_LIVE_SESSIONS`; a unit test may pass another
   * @param {import("./recovery-gate.mjs").Recovery | null} [options.recovery] process ownership: `recover()` sweeps earlier
   *   runs' processes, `retry()` sweeps the unresolved ones again, `blockedReason()` says why a
   *   restore must wait. Every spawn path waits for `recover()`.
   * @param {WorkspaceLocks | null} [options.locks] writer locks. Tests inject a filesystem; production uses `node:fs`.
   */
  constructor({
    createAdapter = (cwd) => /** @type {TrackedAdapter} */ (new CursorAdapter({ cwd })),
    maxLiveSessions = MAX_LIVE_SESSIONS,
    recovery = null,
    locks = null,
  } = {}) {
    if (!Number.isInteger(maxLiveSessions) || maxLiveSessions < 1) throw new Error("maxLiveSessions must be a positive integer.");
    this.createAdapter = createAdapter;
    this.maxLiveSessions = maxLiveSessions;
    /** @type {ProcessTracker<Owner>} */
    this.tracker = new ProcessTracker((owner) => {
      if (owner !== PROBE) this.dropSlot(owner);
    });
    /**
     * runtime → its release in flight. Concurrent releases of one runtime share it.
     * @type {Map<ManagedRuntime, Promise<boolean>>}
     */
    this.releasing = new Map();
    /** @type {Map<string, ManagedRuntime>} */
    this.runtimes = new Map();
    /** Writer locks keyed by canonical workspace identity (`docs/design.md`, "Workspace locks"). */
    this.locks = locks ?? new WorkspaceLocks();
    /**
     * The status check in flight. At most one exists.
     * @type {Promise<unknown> | null}
     */
    this.probe = null;
    this.closed = false;
    /** The startup sweep, and the queue session start, restore, replacement and ending run in. */
    this.gate = new RecoveryGate(recovery);
  }

  /** False until the startup sweep has finished; nothing is constructed before then. */
  get recovered() {
    return this.gate.recovered;
  }

  /** Every adapter constructed and not yet confirmed gone. */
  get processes() {
    return this.tracker.processes;
  }

  /** Adapters whose stop is not confirmed. */
  get unresolved() {
    return this.tracker.unresolved;
  }

  /** Start the startup sweep of earlier runs' processes, or join it. */
  ensureRecovery() {
    return this.gate.ensure();
  }

  /** Live slots in use. */
  get used() {
    return this.runtimes.size;
  }

  /**
   * Run `fn` after every earlier lifecycle step has finished.
   * @template T
   * @param {() => T | Promise<T>} fn
   */
  serialize(fn) {
    return this.gate.serialize(fn);
  }

  /**
   * The runtime that owns `adapter`, the string "probe", or null.
   * @param {TrackedAdapter} adapter
   */
  ownerOf(adapter) {
    return this.tracker.ownerOf(adapter);
  }

  /**
   * Every tracked adapter `owner` still owns (bound, being disposed, or unresolved).
   * @param {Owner} owner
   */
  ownedBy(owner) {
    return this.tracker.ownedBy(owner);
  }

  /**
   * A runtime is stopping while a release runs or it still owns a process not confirmed gone.
   * @param {ManagedRuntime} runtime
   */
  stopping(runtime) {
    return this.releasing.has(runtime) || this.ownedBy(runtime).some((adapter) => adapter !== runtime.adapter);
  }

  /**
   * @param {string} cwd
   * @param {Owner} owner
   */
  construct(cwd, owner) {
    // Defense in depth: every caller already waits for `ensureRecovery()`.
    if (!this.recovered) throw refuse(RECOVERY_PENDING);
    const adapter = this.createAdapter(resolve(cwd));
    this.tracker.track(adapter, owner);
    return adapter;
  }

  /** @returns {import("./start-refusal.mjs").SlotState<ManagedRuntime>} what a start check reads */
  slotState() {
    const { closed, recovered, runtimes, maxLiveSessions } = this;
    return { closed, recovered, runtimes, maxLiveSessions, blockedReason: () => this.gate.blockedReason(), stopping: (held) => this.stopping(held) };
  }

  /**
   * Give `runtime` a Cursor process in `cwd`. Synchronous up to the spawn: capacity is checked
   * and the slot recorded before any await, so two starts can never both take the last slot.
   * A runtime that still owns a process (bound, being stopped, or not confirmed stopped) never
   * gets a second one.
   * @param {ManagedRuntime} runtime
   * @param {string} cwd
   * @param {{ restoring?: boolean, providerSessionId?: string | null }} [options]
   */
  attach(runtime, cwd, { restoring = false, providerSessionId = null } = {}) {
    const refused = startRefusal(this.slotState(), runtime, { restoring, providerSessionId });
    if (refused) throw refused;
    const id = runtime.conversation.id;
    // The lock is taken before the process exists, and dropped only in `dropSlot` (process gone).
    try {
      const title = runtime.conversation.title || "A conversation";
      this.locks.acquire(runtime, cwd, { title, restoring });
    } catch (error) {
      if (error instanceof Error && "workspace" in error && error.workspace === true) throw refuse(error.message, Refusal.WORKSPACE);
      throw error;
    }
    /** @type {TrackedAdapter | null} */
    let adapter = null;
    try {
      adapter = this.construct(cwd, runtime);
      this.runtimes.set(id, runtime);
      runtime.bindAdapter(adapter, { restoring });
      return adapter;
    } catch (error) {
      this.locks.release(runtime);
      if (this.runtimes.get(id) === runtime) this.runtimes.delete(id);
      if (adapter) void this.disposeAdapter(adapter);
      throw error;
    }
  }

  /**
   * Stop `runtime`'s process and free its slot once that process is confirmed gone. The runtime
   * stops listening first, so the disposal is not reported as a disconnect. Concurrent calls share
   * one release; a later call retries any process still unresolved. Never rejects: resolves to
   * whether every process the runtime owned is confirmed gone. If one is not, the runtime keeps its
   * slot and its process stays tracked (and is retried at quit).
   * @param {ManagedRuntime} runtime
   * @returns {Promise<boolean>}
   */
  release(runtime) {
    const inFlight = this.releasing.get(runtime);
    if (inFlight) return inFlight;
    if (runtime.adapter) runtime.unbindAdapter();
    const owned = this.ownedBy(runtime);
    if (owned.length === 0) {
      this.dropSlot(runtime);
      return Promise.resolve(true);
    }
    // `disposeAdapter` never rejects.
    const shared = Promise.all(owned.map((adapter) => this.disposeAdapter(adapter)))
      .then((results) => results.every(Boolean))
      .finally(() => {
        if (this.releasing.get(runtime) === shared) this.releasing.delete(runtime);
        this.dropSlot(runtime);
      });
    this.releasing.set(runtime, shared);
    return shared;
  }

  /**
   * Free `runtime`'s slot, but only when it owns no tracked process and no release is running.
   * @param {ManagedRuntime} runtime
   */
  dropSlot(runtime) {
    const id = runtime.conversation.id;
    if (this.runtimes.get(id) !== runtime || this.releasing.has(runtime)) return;
    if (this.ownedBy(runtime).length > 0) return;
    this.runtimes.delete(id);
    this.locks.release(runtime);
  }

  /**
   * An unexpected exit already means the process is gone (`docs/design.md`, "Session lifecycle"). Forget it, and free
   * the slot and the writer lock, only when the exit was actually observed.
   * @param {ManagedRuntime} runtime
   */
  noteProcessExit(runtime) {
    for (const adapter of this.ownedBy(runtime)) {
      if (processGone(adapter)) this.tracker.forget(adapter);
    }
  }

  /**
   * Stop one adapter's process; see `ProcessTracker.dispose`. Never rejects.
   * @param {TrackedAdapter} adapter
   */
  disposeAdapter(adapter) {
    return this.tracker.dispose(adapter);
  }

  /**
   * Retry every process whose stop was not confirmed (bounded by the connection's timers).
   * Resolves to how many are still unresolved.
   */
  async retryUnresolved() {
    await this.tracker.disposeEvery({ unresolvedOnly: true });
    for (const runtime of [...this.runtimes.values()]) this.dropSlot(runtime);
    return this.unresolved.size;
  }

  /** Sweep earlier runs' unresolved processes again (bounded). Never rejects. */
  retryRecovery() {
    return this.gate.retry();
  }

  /** A runtime still in setup or restore reads login itself; a status check must not spawn then. */
  setupInProgress() {
    return setupInProgress(this.runtimes.values());
  }

  /** The cached login of a live session, or null when no runtime has one (`docs/design.md`, "Sessions"). */
  liveAuth() {
    return liveAuth(this.runtimes.values());
  }

  /**
   * "Check again": one transient probe (`runProbe`) that concurrent checks share.
   * @param {string} cwd
   * @returns {Promise<unknown>}
   */
  checkStatus(cwd) {
    if (this.closed) return Promise.reject(new Error(SHUTTING_DOWN));
    if (this.probe) return this.probe;
    const probe = runProbe(this, cwd).finally(() => {
      if (this.probe === probe) this.probe = null;
    });
    this.probe = probe;
    return probe;
  }

  /**
   * Quit: no new process starts, and every process DeskPet started is stopped in parallel, each
   * bounded by `AcpConnection.dispose`'s timers. Only adapters in `processes` are touched. Resolves
   * to how many processes could not be confirmed gone; those stay tracked, never reported stopped.
   */
  async disposeAll() {
    this.closed = true;
    await this.tracker.disposeEvery();
    for (const runtime of [...this.runtimes.values()]) this.dropSlot(runtime);
    return { unresolved: this.unresolved.size };
  }
}
