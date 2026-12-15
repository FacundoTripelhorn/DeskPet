import { processGone } from "./process-gone.mjs";

/**
 * Every Cursor adapter `SessionManager` constructed and has not confirmed gone, with its one
 * owner (`docs/design.md`, "Sessions"). Shutdown iterates `processes`, not the runtime registry,
 * so no bookkeeping gap can orphan a process. An adapter is never transferred to another owner.
 */

/**
 * The parts of an adapter the tracker uses to stop it and see it exit.
 * @typedef {import("./process-gone.mjs").AdapterProcess & {
 *   disposed?: boolean,
 *   dispose: () => Promise<unknown>,
 *   connection?: (NonNullable<import("./process-gone.mjs").AdapterProcess["connection"]> & {
 *     dispose?: () => Promise<unknown>,
 *     whenAllExited?: () => Promise<unknown>,
 *     exitPromise?: Promise<unknown> | null,
 *   }) | null,
 * }} TrackedAdapter
 */

/**
 * Why an adapter's stop is not confirmed.
 * @typedef {{ owner: unknown, error: unknown, watched?: boolean }} Unresolved
 */

/**
 * @template Owner
 */
export class ProcessTracker {
  /** @type {Set<TrackedAdapter>} */
  processes = new Set();
  /**
   * adapter → its owner, while the adapter is tracked.
   * @type {Map<TrackedAdapter, Owner>}
   */
  owners = new Map();
  /**
   * adapter → its cleanup in flight, resolving to whether the process is confirmed gone.
   * @type {Map<TrackedAdapter, Promise<boolean>>}
   */
  disposing = new Map();
  /**
   * adapter → why its cleanup is not confirmed. Such an adapter stays tracked and owned.
   * @type {Map<TrackedAdapter, Unresolved>}
   */
  unresolved = new Map();
  #onGone;

  /** @param {(owner: Owner) => void} onGone called once an owner's process is confirmed gone */
  constructor(onGone) {
    this.#onGone = onGone;
  }

  /**
   * @param {TrackedAdapter} adapter
   * @param {Owner} owner
   */
  track(adapter, owner) {
    this.processes.add(adapter);
    this.owners.set(adapter, owner);
  }

  /**
   * The owner of `adapter`, or null.
   * @param {TrackedAdapter} adapter
   */
  ownerOf(adapter) {
    return this.owners.get(adapter) ?? null;
  }

  /**
   * Every tracked adapter `owner` still owns (bound, being disposed, or unresolved).
   * @param {Owner} owner
   */
  ownedBy(owner) {
    /** @type {TrackedAdapter[]} */
    const owned = [];
    for (const [adapter, holder] of this.owners) {
      if (holder === owner) owned.push(adapter);
    }
    return owned;
  }

  /**
   * Stop one adapter's process. Concurrent callers share one attempt. Never rejects: resolves to
   * whether the process is confirmed gone (see `processGone`). Only then does the adapter leave
   * `processes` and `owners`. Otherwise it stays tracked and owned as `unresolved`, its exit is
   * still watched, and a later call retries the connection's bounded stop sequence (the adapter's
   * own `dispose()` returns early once `disposed` is set, so a retry goes to the connection).
   * @param {TrackedAdapter} adapter
   * @returns {Promise<boolean>}
   */
  dispose(adapter) {
    const inFlight = this.disposing.get(adapter);
    if (inFlight) return inFlight;
    if (!this.processes.has(adapter)) return Promise.resolve(true);
    const attempt = (async () => {
      let failure = null;
      try {
        if (!adapter.disposed) await adapter.dispose();
        else await adapter.connection?.dispose?.();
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

  /**
   * An unresolved process that exits later is forgotten then, and its owner told.
   * @param {TrackedAdapter} adapter
   */
  watchExit(adapter) {
    const connection = adapter.connection;
    const exited = typeof connection?.whenAllExited === "function" ? connection.whenAllExited() : connection?.exitPromise;
    const record = this.unresolved.get(adapter);
    if (!exited || !record || record.watched) return;
    record.watched = true;
    exited.then(() => {
      if (!this.processes.has(adapter) || this.disposing.has(adapter) || !processGone(adapter)) return;
      this.forget(adapter);
    }, () => {
      // A failed exit wait proves nothing; the process stays unresolved and is retried later.
    });
  }

  /**
   * The process is confirmed gone: drop every record of it, and tell its owner.
   * @param {TrackedAdapter} adapter
   */
  forget(adapter) {
    const owner = this.owners.get(adapter);
    this.processes.delete(adapter);
    this.owners.delete(adapter);
    this.unresolved.delete(adapter);
    if (owner !== undefined) this.#onGone(owner);
  }

  /** Retry every process whose stop was not confirmed, and every tracked process at quit. */
  async disposeEvery({ unresolvedOnly = false } = {}) {
    const adapters = unresolvedOnly ? [...this.unresolved.keys()] : [...this.processes];
    await Promise.all(adapters.map((adapter) => this.dispose(adapter)));
  }
}
