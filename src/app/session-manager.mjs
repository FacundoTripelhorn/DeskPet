import { resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { unsentError } from "./conversation-runtime.mjs";

/** The shipped limit until the concurrent-sessions UI exists (Issue #30, PR 5). */
export const MAX_LIVE_SESSIONS = 1;

export const CAPACITY_REACHED = "One Cursor session is already open.";

/**
 * Owns every Cursor adapter DeskPet starts and the lifecycle of the conversations that use them
 * (Issue #30, architecture §3.3, §6). It is the only code that constructs or disposes a
 * `CursorAdapter`.
 *
 * - `processes` holds every adapter constructed and not yet confirmed disposed: runtime adapters,
 *   handshakes that failed halfway, abandoned restores, and the status probe. Shutdown iterates
 *   it, not the runtime registry, so no bookkeeping gap can orphan a process.
 * - `runtimes` maps a DeskPet conversation id to the runtime that owns a process. Its size is the
 *   capacity in use; a runtime leaves it only after its adapter's `dispose()` resolved.
 * - Every adapter has exactly one owner for its whole life: one runtime, or the `probe`. It is
 *   never transferred.
 *
 * It knows nothing about the panel, focus, previews or the tray.
 */
export class SessionManager {
  /**
   * @param {object} options
   * @param {(cwd: string) => CursorAdapter} [options.createAdapter] adapter factory
   * @param {number} [options.maxLiveSessions] defaults to the shipped limit of 1
   */
  constructor({ createAdapter = (cwd) => new CursorAdapter({ cwd }), maxLiveSessions = MAX_LIVE_SESSIONS } = {}) {
    if (!Number.isInteger(maxLiveSessions) || maxLiveSessions < 1) throw new Error("maxLiveSessions must be a positive integer.");
    this.createAdapter = createAdapter;
    this.maxLiveSessions = maxLiveSessions;
    this.processes = new Set();
    /** adapter → its owner (a runtime, or the string "probe"). */
    this.owners = new Map();
    /** adapter → its disposal in flight. */
    this.disposing = new Map();
    this.runtimes = new Map();
    /** `{ adapter, promise }` while a status check runs. At most one exists. */
    this.probe = null;
    this.closed = false;
    /** Serializes session start, restore, replacement and ending, as the controller always did. */
    this.lock = Promise.resolve();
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

  construct(cwd, owner) {
    const adapter = this.createAdapter(resolve(cwd));
    this.processes.add(adapter);
    this.owners.set(adapter, owner);
    return adapter;
  }

  /**
   * Give `runtime` a Cursor process in `cwd`. Synchronous up to the spawn: capacity is checked
   * and the slot recorded before any await, so two starts can never both take the last slot.
   * A runtime that already owns a process in another folder must release it first.
   */
  attach(runtime, cwd, { restoring = false } = {}) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (runtime.adapter) throw new Error("This conversation already has a Cursor process.");
    const id = runtime.conversation.id;
    const holder = this.runtimes.get(id);
    if (holder && holder !== runtime) throw new Error("This conversation already has a Cursor session.");
    if (!holder && this.runtimes.size >= this.maxLiveSessions) {
      const refused = unsentError(CAPACITY_REACHED);
      refused.capacity = true;
      throw refused;
    }
    const adapter = this.construct(cwd, runtime);
    this.runtimes.set(id, runtime);
    runtime.bindAdapter(adapter, { restoring });
    return adapter;
  }

  /**
   * Stop `runtime`'s process and free its slot. The runtime stops listening first, so the
   * disposal is not reported as a disconnect; the slot is freed only after `dispose()` resolved
   * (process exited, or the 5 s + 3 s kill path finished). Safe to repeat.
   */
  async release(runtime) {
    const adapter = runtime.adapter ? runtime.unbindAdapter() : null;
    try {
      if (adapter) await this.disposeAdapter(adapter);
    } finally {
      const id = runtime.conversation.id;
      if (this.runtimes.get(id) === runtime && !runtime.adapter) this.runtimes.delete(id);
    }
  }

  /**
   * Dispose one adapter. Concurrent callers (a restore releasing its own runtime while quit
   * disposes everything) share the same disposal, so the adapter leaves `processes` only when
   * its process really finished.
   */
  disposeAdapter(adapter) {
    let pending = this.disposing.get(adapter);
    if (!pending) {
      pending = (async () => {
        try {
          if (!adapter.disposed) await adapter.dispose();
        } finally {
          this.processes.delete(adapter);
          this.owners.delete(adapter);
          this.disposing.delete(adapter);
        }
      })();
      this.disposing.set(adapter, pending);
    }
    return pending;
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
   * `authenticate`, is never handed to a runtime, holds no slot, and is always disposed when its
   * handshake settles. Concurrent checks share the one probe. Resolves with the adapter's auth.
   */
  checkStatus(cwd) {
    if (this.closed) return Promise.reject(new Error("DeskPet is shutting down."));
    if (this.probe) return this.probe.promise;
    const adapter = this.construct(cwd, "probe");
    const entry = { adapter, promise: null };
    entry.promise = (async () => {
      try {
        return await adapter.recheckAuth();
      } finally {
        try {
          await this.disposeAdapter(adapter);
        } finally {
          if (this.probe === entry) this.probe = null;
        }
      }
    })();
    this.probe = entry;
    return entry.promise;
  }

  /**
   * Quit: no new process starts, and every process DeskPet started is disposed in parallel, each
   * bounded by `AcpConnection.dispose`'s timers. Only adapters in `processes` are touched.
   */
  async disposeAll() {
    this.closed = true;
    await Promise.allSettled([...this.processes].map((adapter) => this.disposeAdapter(adapter)));
    for (const [id, runtime] of this.runtimes) {
      if (!runtime.adapter || runtime.adapter.disposed) this.runtimes.delete(id);
    }
  }
}
