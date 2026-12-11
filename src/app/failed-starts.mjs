/**
 * Conversations whose first start failed, the draft's included. With several sessions their process,
 * slot and writer lock are already released (`docs/design.md`, "Sessions"); this only keeps them reachable
 * from Active now, so the unsent text can be sent again (`start-attempts.mjs` keeps their folder).
 * An entry stays through retries that fail as well, and goes away once its conversation starts,
 * or when the person dismisses it while the panel shows it (`DeskPetController.dismissFailedStart`).
 */

/**
 * @typedef {import("./general-chat.mjs").StartContext} StartContext
 * @typedef {{
 *   conversation: { id: string },
 *   sessions: ReadonlyArray<unknown>,
 * }} StartRuntime
 * @typedef {{ runtime: StartRuntime, context: StartContext }} FailedStart
 */

export class FailedStarts {
  constructor() {
    /** @type {Map<string, FailedStart>} */
    this.byId = new Map();
  }

  /**
   * @param {StartRuntime} runtime
   * @param {StartContext} context where the start was made
   */
  add(runtime, context) {
    this.byId.set(runtime.conversation.id, { runtime, context });
  }

  /**
   * The failed starts whose conversation has no Cursor session yet. A retry that is still
   * connecting, or that failed while on screen, keeps its entry; only a session it got drops it.
   * (`conversationStarted()` is not enough: it is already true while `session/new` is pending.)
   * @returns {FailedStart[]}
   */
  entries() {
    for (const [id, entry] of this.byId) {
      if (entry.runtime.sessions.length > 0) this.byId.delete(id);
    }
    return [...this.byId.values()];
  }

  /** @param {string} id */
  get(id) {
    return this.entries().find((entry) => entry.runtime.conversation.id === id) ?? null;
  }

  /**
   * Forget a failed start: it is no longer listed or reachable. It held nothing, so nothing else
   * changes.
   * @param {string} id
   */
  remove(id) {
    this.byId.delete(id);
  }
}
