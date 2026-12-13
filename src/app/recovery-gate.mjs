/**
 * The startup sweep of earlier runs' processes, and the one queue every session lifecycle step
 * runs in (`docs/design.md`, "Sessions"). Nothing may spawn, check or restore before the sweep
 * has finished.
 */

/**
 * Process ownership, as far as the gate needs it.
 * @typedef {{ recover: () => Promise<unknown>, retry: () => Promise<unknown>, blockedReason?: () => string | null }} Recovery
 */

export class RecoveryGate {
  /** @type {Promise<void> | null} the startup sweep, once started; never rejects */
  #sweep;
  /** @type {Promise<unknown>} the last lifecycle step queued */
  #last = Promise.resolve();

  /** @param {Recovery | null} recovery */
  constructor(recovery) {
    this.recovery = recovery;
    /** False until the startup sweep has finished; nothing is constructed before then. */
    this.recovered = !recovery;
    this.#sweep = recovery ? null : Promise.resolve();
  }

  /**
   * Start the startup sweep, or join it. main starts it as soon as DeskPet holds its
   * single-instance lock; every lifecycle step and status check waits for it anyway.
   */
  ensure() {
    this.#sweep ??= Promise.resolve()
      .then(() => this.recovery?.recover())
      // A failed sweep leaves its records unresolved; `blockedReason()` keeps reporting them.
      .catch(() => undefined)
      .then(() => {
        this.recovered = true;
      });
    return this.#sweep;
  }

  /** Why a restore must wait for an earlier run's process, or null. */
  blockedReason() {
    return this.recovery?.blockedReason?.() ?? null;
  }

  /**
   * Sweep earlier runs' unresolved processes again (bounded). A restore calls this before
   * `attach`, so a sweep that failed at startup (a query timeout, say) does not block Continue
   * for the rest of the run once it succeeds. Never rejects.
   */
  async retry() {
    await this.ensure();
    if (!this.blockedReason()) return;
    try {
      await this.recovery?.retry();
    } catch {
      // `blockedReason()` still reports it.
    }
  }

  /**
   * Run `fn` after the sweep and every earlier lifecycle step have finished.
   * @template T
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  async serialize(fn) {
    const previous = this.#last;
    /** @type {() => void} */
    let release = () => {};
    this.#last = new Promise((resolveGate) => {
      release = () => resolveGate(undefined);
    });
    try {
      if (!this.recovered) await this.ensure();
      await previous;
      return await fn();
    } finally {
      release();
    }
  }
}
