/**
 * Conversations whose first start failed after focus had moved to another one. Their process,
 * slot and writer lock are already released (architecture §5.1); this only keeps them reachable
 * from Active now, with the folder they were started in, so the unsent text can be sent again.
 * An entry goes away once its conversation has a slot again.
 */

/**
 * @typedef {{ kind: string, cwd: string, label: string }} StartContext
 * @typedef {{
 *   conversation: { id: string },
 *   lifecycle?: string,
 *   conversationStarted(): boolean,
 * }} StartRuntime
 * @typedef {{ runtime: StartRuntime, context: StartContext, directory: string | null }} FailedStart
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
    const directory = context.kind === "project" ? context.cwd : null;
    this.byId.set(runtime.conversation.id, { runtime, context, directory });
  }

  /**
   * The failed starts that still have no slot. Entries whose conversation started since are dropped.
   * @returns {FailedStart[]}
   */
  entries() {
    for (const [id, entry] of this.byId) {
      if (entry.runtime.conversationStarted() || entry.runtime.lifecycle !== "draft") this.byId.delete(id);
    }
    return [...this.byId.values()];
  }

  /** @param {string} id */
  get(id) {
    return this.entries().find((entry) => entry.runtime.conversation.id === id) ?? null;
  }
}
