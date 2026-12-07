import { ContextKind } from "./context-kind.mjs";

/**
 * Conversations whose first start failed after focus had moved to another one. Their process,
 * slot and writer lock are already released (architecture §5.1); this only keeps them reachable
 * from Active now, with the folder they were started in, so the unsent text can be sent again.
 * An entry stays through retries that fail as well, and goes away once its conversation starts.
 */

/**
 * @typedef {import("./general-chat.mjs").StartContext} StartContext
 * @typedef {{
 *   conversation: { id: string },
 *   sessions: ReadonlyArray<unknown>,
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
   * @returns {FailedStart} the entry kept for it
   */
  add(runtime, context) {
    const directory = context.kind === ContextKind.PROJECT ? context.cwd : null;
    const entry = { runtime, context, directory };
    this.byId.set(runtime.conversation.id, entry);
    return entry;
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
}
