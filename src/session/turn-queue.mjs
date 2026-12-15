/**
 * Holds instructions while a Cursor turn is active.
 * Mid-turn steering was not verified, so this queue never sends during a turn.
 * Cancellation and failure do not start whatever was waiting.
 */
const continueQueuedTurn = Symbol("continueQueuedTurn");

/** Why the waiting instructions were dropped. */
export const DiscardReason = Object.freeze({ CANCELLED: "cancelled", FAILED: "failed" });

/**
 * The adapter surface the queue uses (`CursorAdapter` in the app).
 * @typedef {object} QueueAdapter
 * @property {{ steering?: boolean }} capabilities
 * @property {boolean} busy
 * @property {boolean} [cancelRequested]
 * @property {(event: { type: string, [field: string]: unknown }) => void} emit
 * @property {(request: { sessionId: string, text: string }) => Promise<{ stopReason?: string } | undefined>} send
 */

/** @typedef {{ sessionId: string, text: string, messageId: string | null }} PendingInstruction */

export class TurnQueue {
  /** @param {QueueAdapter} adapter */
  constructor(adapter) {
    this.adapter = adapter;
    /** @type {PendingInstruction[]} */
    this.pending = [];
    this.locked = false;
  }

  /** Whether a new instruction submitted now would wait instead of being sent. */
  wouldQueue() {
    return this.shouldQueue(false);
  }

  /** @param {boolean} continuing */
  shouldQueue(continuing) {
    return this.adapter.capabilities.steering === false
      && (this.adapter.busy || this.locked || (!continuing && this.pending.length > 0));
  }

  /**
   * @param {string} sessionId
   * @param {string} text
   * @param {unknown} [mode] Internal: only `continueQueuedTurn` has a meaning.
   * @param {string | null} [messageId]
   */
  async submit(sessionId, text, mode, messageId = null) {
    const continuing = mode === continueQueuedTurn;
    if (this.shouldQueue(continuing)) {
      this.pending.push({ sessionId, text, messageId });
      this.adapter.emit({ type: "instruction_queued", sessionId, position: this.pending.length });
      return { queued: true, position: this.pending.length };
    }

    this.locked = true;
    let result;
    let failed = false;
    try {
      result = await this.adapter.send({ sessionId, text });
      return { queued: false, result };
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      this.locked = false;
      const stopReason = result?.stopReason;
      const cancelled = stopReason === "cancelled" || this.adapter.cancelRequested === true;
      if (!failed && stopReason === "end_turn" && !cancelled) this.drainNext();
      else this.discardPending(cancelled ? DiscardReason.CANCELLED : DiscardReason.FAILED);
    }
  }

  /** Atomically remove only a waiting instruction, never one already drained. */
  /** @param {unknown} messageId */
  removePending(messageId) {
    if (typeof messageId !== "string") return false;
    const index = this.pending.findIndex((entry) => entry.messageId === messageId);
    if (index === -1) return false;
    this.pending.splice(index, 1);
    return true;
  }

  drainNext() {
    const next = this.pending.shift();
    if (!next) return;
    this.submit(next.sessionId, next.text, continueQueuedTurn).catch((error) => {
      if (error?.reported === true) return;
      this.adapter.emit({
        type: "run_failed",
        sessionId: next.sessionId,
        message: error?.message ?? "Queued instruction failed",
      });
    });
  }

  /** @param {string} reason */
  discardPending(reason) {
    const discarded = this.pending.splice(0, this.pending.length);
    for (const entry of discarded) {
      this.adapter.emit({
        type: "instruction_discarded",
        sessionId: entry.sessionId,
        reason,
      });
    }
  }
}
