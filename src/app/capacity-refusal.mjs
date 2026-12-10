import { allowsSeveral, refusedAtLimit } from "./session-limits.mjs";

/**
 * The start the panel's at-capacity note explains (architecture §15.2): a conversation whose
 * start was refused because every session slot was taken by a live session. It is remembered for
 * that conversation only, replaced by its next attempt, and forgotten as soon as a slot frees, so
 * a set that fills up again never brings the note back without a new refusal. It holds nothing
 * and changes no session; with one session allowed it never records anything.
 */

/** @typedef {{ conversation: { id: string } }} RefusedRuntime */

export class CapacityRefusal {
  constructor() {
    /** @type {string | null} */
    this.conversationId = null;
  }

  /**
   * A start failed: remember it when it was refused at the limit.
   * @param {RefusedRuntime} runtime
   * @param {{ capacity?: unknown, message?: unknown } | null | undefined} error what the start threw
   * @param {number} limit
   */
  noteFailure(runtime, error, limit) {
    if (allowsSeveral(limit) && refusedAtLimit(error, limit)) this.conversationId = runtime.conversation.id;
  }

  /**
   * The conversation tries to start again: its earlier refusal no longer describes it.
   * @param {RefusedRuntime} runtime
   */
  noteAttempt(runtime) {
    if (this.conversationId === runtime.conversation.id) this.conversationId = null;
  }

  /**
   * Whether the note applies to the conversation on screen.
   * @param {RefusedRuntime} runtime the focused conversation
   * @param {{ viewing: boolean, used: number, limit: number }} state whether a saved conversation
   *   is shown over it, and the slots in use and allowed now
   */
  shown(runtime, { viewing, used, limit }) {
    if (used < limit) this.conversationId = null;
    return !viewing && this.conversationId === runtime.conversation.id;
  }
}
