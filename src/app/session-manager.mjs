// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { basename, resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { unsentError } from "./conversation-runtime.mjs";
import { RECOVERY_PENDING } from "./process-ownership.mjs";
import { WorkspaceLocks } from "./workspace-locks.mjs";

/** The shipped limit until the concurrent-sessions UI exists (Issue #30, PR 5). */
export const MAX_LIVE_SESSIONS = 1;

export const CAPACITY_REACHED = "One Cursor session is already open.";

/** Refusal when `maxLiveSessions` is already full. Limit 1 keeps the original sentence. */
export function capacityMessage(limit) {
  if (limit <= 1) return CAPACITY_REACHED;
  return `${limit} of ${limit} Cursor sessions are running. End one to start another.`;
}

/** A slot is still held by a process DeskPet is stopping, or could not confirm stopped. */
export const PREVIOUS_STOPPING = "DeskPet is still stopping the previous Cursor process. Try again in a moment.";

/** Nothing may start before the startup sweep of earlier runs' processes has finished (Issue #52). */
export { RECOVERY_PENDING };

/**
 * Whether an adapter's process is known to be gone. `adapter.disposed` and a resolved
 * `dispose()` prove nothing: `CursorAdapter.dispose()` sets `disposed` before it waits, and
 * `AcpConnection.dispose()` resolves after its kill timers even if no exit was seen. Only an
 * observed exit counts, or a child that never became an OS process (no pid: the spawn failed).
 * A child the connection dropped without a confirmed exit (Issue #52: a guarded child whose agent
 * could not be confirmed stopped) keeps the adapter "not gone".
 */
export function processGone(adapter) {
  const connection = adapter?.connection;
  if (!connection) return false;
  if (connection.abandoned?.size > 0) return false;
  const child = connection.child;
  if (!child) return true;
  if (child.pid == null) return true;
  return connection.exitSettled === true || typeof child.exitCode === "number" || typeof child.signalCode === "string";
}

function refuse(message) {
  const error = unsentError(message);
  error.capacity = true;
  return error;
}

/** A start refused before anything is spawned, for a reason other than capacity. */
function blocked(message, flag) {
  const error = unsentError(message);
  error[flag] = true;
  return error;
}

/**
 * Owns every Cursor adapter DeskPet starts and the lifecycle of the conversations that use them
 * (Issue #30, architecture §3.3, §6). It is the only code that constructs or disposes a
 * `CursorAdapter`.
 *
 * - `processes` holds every adapter constructed and not yet confirmed gone: runtime adapters,
 *   handshakes that failed halfway, abandoned restores, the status probe, and any adapter whose
 *   cleanup failed or whose exit was never observed (`unresolved`). Shutdown iterates it, not the
 *   runtime registry, so no bookkeeping gap can orphan a process.
 * - `owners` maps each tracked adapter to its one owner (a runtime, or "probe") for as long as it
 *   is tracked. An adapter is never transferred.
 * - `runtimes` maps a DeskPet conversation id to the runtime holding a slot. Its size is the
 *   capacity in use. A runtime keeps its slot while it owns any tracked adapter, so a slot is
 *   freed only once its process is confirmed gone.
 *
 * It knows nothing about the panel, focus, previews or the tray.
 */
export class SessionManager {
  /**
   * @param {object} options
   * @param {(cwd: string) => CursorAdapter} [options.createAdapter] adapter factory
   * @param {number} [options.maxLiveSessions] defaults to the shipped limit of 1
   * @param {object|null} [options.recovery] process ownership (Issue #52): `recover()` sweeps earlier
   *   runs' processes, `retry()` sweeps the unresolved ones again, `blockedReason()` says why a
   *   restore must wait. Every spawn path waits for `recover()`.
   * @param {WorkspaceLocks | null} [options.locks] writer locks. Tests inject a filesystem; production uses `node:fs`.
   */
  constructor({
    createAdapter = (cwd) => new CursorAdapter({ cwd }),
    maxLiveSessions = MAX_LIVE_SESSIONS,
    recovery = null,
    locks = null,
  } = {}) {
    if (!Number.isInteger(maxLiveSessions) || maxLiveSessions < 1) throw new Error("maxLiveSessions must be a positive integer.");
    this.createAdapter = createAdapter;
    this.maxLiveSessions = maxLiveSessions;
    this.processes = new Set();
    /** adapter → its owner (a runtime, or the string "probe"), while the adapter is tracked. */
    this.owners = new Map();
    /** adapter → its cleanup in flight, resolving to whether the process is confirmed gone. */
    this.disposing = new Map();
    /** adapter → why its cleanup is not confirmed. Such an adapter stays tracked and owned. */
    this.unresolved = new Map();
    /** runtime → its release in flight. Concurrent releases of one runtime share it. */
    this.releasing = new Map();
    this.runtimes = new Map();
    /** Writer locks keyed by canonical workspace identity (architecture §7). */
    this.locks = locks ?? new WorkspaceLocks();
    /** `{ adapter, promise }` while a status check runs. At most one exists. */
    this.probe = null;
    this.closed = false;
    this.recovery = recovery;
    /** False until the startup sweep has finished; nothing is constructed before then. */
    this.recovered = !recovery;
    /** The startup sweep, once started (`ensureRecovery`). Never rejects. */
    this.recoveryGate = recovery ? null : Promise.resolve();
    /** Serializes session start, restore, replacement and ending, as the controller always did. */
    this.lock = Promise.resolve();
  }

  /**
   * Start the startup sweep of earlier runs' processes (Issue #52), or join it. main starts it as
   * soon as DeskPet holds its single-instance lock; every lifecycle step and status check waits
   * for it anyway, so nothing can spawn, check or restore before it has finished.
   */
  ensureRecovery() {
    this.recoveryGate ??= Promise.resolve()
      .then(() => this.recovery.recover())
      .catch(() => {})
      .then(() => {
        this.recovered = true;
      });
    return this.recoveryGate;
  }

  /** Live slots in use. */
  get used() {
    return this.runtimes.size;
  }

  /** Run `fn` after every earlier lifecycle step has finished. */
  async serialize(fn) {
    const previous = this.lock;
    let release = () => {};
    const gate = new Promise((resolveGate) => {
      release = resolveGate;
    });
    this.lock = gate;
    try {
      if (!this.recovered) await this.ensureRecovery();
      await previous;
      return await fn();
    } finally {
      release();
    }
  }

  /** The runtime that owns `adapter`, the string "probe", or null. */
  ownerOf(adapter) {
    return this.owners.get(adapter) ?? null;
  }

  /** Every tracked adapter `owner` still owns (bound, being disposed, or unresolved). */
  ownedBy(owner) {
    const owned = [];
    for (const [adapter, holder] of this.owners) {
      if (holder === owner) owned.push(adapter);
    }
    return owned;
  }

  /** A runtime is stopping while a release runs or it still owns a process not confirmed gone. */
  stopping(runtime) {
    return this.releasing.has(runtime) || this.ownedBy(runtime).some((adapter) => adapter !== runtime.adapter);
  }

  construct(cwd, owner) {
    // Defense in depth: every caller already waits for `ensureRecovery()`.
    if (!this.recovered) throw refuse(RECOVERY_PENDING);
    const adapter = this.createAdapter(resolve(cwd));
    this.processes.add(adapter);
    this.owners.set(adapter, owner);
    return adapter;
  }

  /**
   * Give `runtime` a Cursor process in `cwd`. Synchronous up to the spawn: capacity is checked
   * and the slot recorded before any await, so two starts can never both take the last slot.
   * A runtime that still owns a process (bound, being stopped, or not confirmed stopped) never
   * gets a second one.
   */
  attach(runtime, cwd, { restoring = false, providerSessionId = null } = {}) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (runtime.adapter) throw new Error("This conversation already has a Cursor process.");
    if (!this.recovered) throw refuse(RECOVERY_PENDING);
    // A restore may `session/load` a session an earlier run's process still holds (Issue #52).
    if (restoring) {
      const blocked = this.recovery?.blockedReason?.() ?? null;
      if (blocked) throw refuse(blocked);
    }
    if (this.stopping(runtime)) throw refuse(PREVIOUS_STOPPING);
    const id = runtime.conversation.id;
    const holder = this.runtimes.get(id);
    if (holder && holder !== runtime) {
      if (this.stopping(holder)) throw refuse(PREVIOUS_STOPPING);
      throw new Error("This conversation already has a Cursor session.");
    }
    if (!holder && this.runtimes.size >= this.maxLiveSessions) {
      const draining = [...this.runtimes.values()].some((held) => this.stopping(held));
      throw refuse(draining ? PREVIOUS_STOPPING : capacityMessage(this.maxLiveSessions));
    }
    if (providerSessionId) {
      for (const held of this.runtimes.values()) {
        if (held !== runtime && held.conversation.providerSessionId === providerSessionId) {
          throw blocked("This Cursor session is already open.", "capacity");
        }
      }
    }
    // The lock is taken before the process exists, and dropped only in `dropSlot` (process gone).
    try {
      this.locks.acquire(runtime, cwd, {
        title: runtime.conversation.title || "A conversation",
        folder: basename(resolve(cwd)) || "this folder",
      });
    } catch (error) {
      if (error?.workspace === true) throw blocked(error.message, "workspace");
      throw error;
    }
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
    const shared = (async () => {
      try {
        const results = await Promise.all(owned.map((adapter) => this.disposeAdapter(adapter)));
        return results.every(Boolean);
      } finally {
        if (this.releasing.get(runtime) === shared) this.releasing.delete(runtime);
        this.dropSlot(runtime);
      }
    })();
    this.releasing.set(runtime, shared);
    return shared;
  }

  /** Free `runtime`'s slot, but only when it owns no tracked process and no release is running. */
  dropSlot(runtime) {
    const id = runtime.conversation.id;
    if (this.runtimes.get(id) !== runtime || this.releasing.has(runtime)) return;
    if (this.ownedBy(runtime).length > 0) return;
    this.runtimes.delete(id);
    this.locks.release(runtime);
  }

  /**
   * An unexpected exit already means the process is gone (architecture §5.1). Forget it, and free
   * the slot and the writer lock, only when the exit was actually observed.
   */
  noteProcessExit(runtime) {
    for (const adapter of this.ownedBy(runtime)) {
      if (processGone(adapter)) this.forget(adapter);
    }
  }

  /**
   * Stop one adapter's process. Concurrent callers share one attempt. Never rejects: resolves to
   * whether the process is confirmed gone (see `processGone`). Only then does the adapter leave
   * `processes` and `owners`. Otherwise it stays tracked and owned as `unresolved`, its exit is
   * still watched, and a later call retries the connection's bounded stop sequence (the adapter's
   * own `dispose()` returns early once `disposed` is set, so a retry goes to the connection).
   */
  disposeAdapter(adapter) {
    const inFlight = this.disposing.get(adapter);
    if (inFlight) return inFlight;
    if (!this.processes.has(adapter)) return Promise.resolve(true);
    const attempt = (async () => {
      let failure = null;
      try {
        if (!adapter.disposed) await adapter.dispose();
        else await adapter.connection?.dispose();
      } catch (error) {
        failure = error;
      }
      if (processGone(adapter)) {
        this.forget(adapter);
        return true;
      }
      this.unresolved.set(adapter, { owner: this.owners.get(adapter), error: failure });
      this.watchExit(adapter);
      return false;
    })();
    const shared = attempt.finally(() => {
      if (this.disposing.get(adapter) === shared) this.disposing.delete(adapter);
    });
    this.disposing.set(adapter, shared);
    return shared;
  }

  /** An unresolved process that exits later is forgotten then, and its runtime's slot freed. */
  watchExit(adapter) {
    const connection = adapter.connection;
    const exited = typeof connection?.whenAllExited === "function" ? connection.whenAllExited() : connection?.exitPromise;
    if (!exited || this.unresolved.get(adapter)?.watched) return;
    this.unresolved.get(adapter).watched = true;
    exited.then(() => {
      if (!this.processes.has(adapter) || this.disposing.has(adapter) || !processGone(adapter)) return;
      this.forget(adapter);
    }, () => {});
  }

  /** The process is confirmed gone: drop every record of it, and free its runtime's slot. */
  forget(adapter) {
    const owner = this.owners.get(adapter);
    this.processes.delete(adapter);
    this.owners.delete(adapter);
    this.unresolved.delete(adapter);
    if (owner && owner !== "probe") this.dropSlot(owner);
  }

  /**
   * Retry every process whose stop was not confirmed (bounded by the connection's timers).
   * Resolves to how many are still unresolved.
   */
  async retryUnresolved() {
    await Promise.all([...this.unresolved.keys()].map((adapter) => this.disposeAdapter(adapter)));
    for (const runtime of [...this.runtimes.values()]) this.dropSlot(runtime);
    return this.unresolved.size;
  }

  /**
   * Sweep earlier runs' unresolved processes again (bounded). A restore calls this before
   * `attach`, so a sweep that failed at startup (a query timeout, say) does not block Continue
   * for the rest of the run once it succeeds. Never rejects.
   */
  async retryRecovery() {
    await this.ensureRecovery();
    if (!this.recovery?.blockedReason?.()) return;
    try {
      await this.recovery.retry();
    } catch {
      // `blockedReason()` still reports it.
    }
  }

  /** A runtime still in setup or restore reads login itself; a status check must not spawn then. */
  setupInProgress() {
    for (const runtime of this.runtimes.values()) {
      if (runtime.lifecycle === "restoring") return true;
      if (runtime.adapter?.sessionReservation && !runtime.adapter.sessionId) return true;
    }
    return false;
  }

  /** The cached login of a live session, or null when no runtime has one (architecture §6.3). */
  liveAuth() {
    for (const runtime of this.runtimes.values()) {
      const adapter = runtime.adapter;
      if (adapter && !adapter.disposed && (adapter.sessionId || adapter.busy || adapter.sessionReservation)) return adapter.auth;
    }
    return null;
  }

  /**
   * "Check again" (architecture §6.3): a transient probe that only runs `initialize` and
   * `authenticate`, is never handed to a runtime, holds no slot, and is always stopped when its
   * handshake settles. Concurrent checks share the one probe. An earlier probe whose stop was not
   * confirmed is retried first, so two probe processes never run at once. Resolves with the
   * adapter's auth.
   */
  checkStatus(cwd) {
    if (this.closed) return Promise.reject(new Error("DeskPet is shutting down."));
    if (this.probe) return this.probe.promise;
    const entry = { adapter: null, promise: null };
    entry.promise = (async () => {
      // Synchronous up to the spawn once recovered, as before (no extra await).
      if (!this.recovered) await this.ensureRecovery();
      for (const stale of this.ownedBy("probe")) {
        if (!(await this.disposeAdapter(stale))) throw new Error(PREVIOUS_STOPPING);
      }
      if (this.closed) throw new Error("DeskPet is shutting down.");
      const adapter = this.construct(cwd, "probe");
      entry.adapter = adapter;
      try {
        return await adapter.recheckAuth();
      } finally {
        await this.disposeAdapter(adapter);
      }
    })().finally(() => {
      if (this.probe === entry) this.probe = null;
    });
    this.probe = entry;
    return entry.promise;
  }

  /**
   * Quit: no new process starts, and every process DeskPet started is stopped in parallel, each
   * bounded by `AcpConnection.dispose`'s timers. Only adapters in `processes` are touched. Resolves
   * to how many processes could not be confirmed gone; those stay tracked, never reported stopped.
   */
  async disposeAll() {
    this.closed = true;
    await Promise.all([...this.processes].map((adapter) => this.disposeAdapter(adapter)));
    for (const runtime of [...this.runtimes.values()]) this.dropSlot(runtime);
    return { unresolved: this.unresolved.size };
  }
}
