/**
 * Holds instructions while a Cursor turn is active.
 * Mid-turn steering was not verified, so this queue never sends during a turn.
 */
export class TurnQueue {
  constructor(adapter) {
    this.adapter = adapter;
    this.pending = [];
    this.locked = false;
  }

  async submit(sessionId, text) {
    if (this.adapter.capabilities.steering === false && (this.adapter.busy || this.locked || this.pending.length > 0)) {
      this.pending.push({ sessionId, text });
      this.adapter.emit({ type: "instruction_queued", sessionId, position: this.pending.length });
      return { queued: true, position: this.pending.length };
    }

    this.locked = true;
    try {
      const result = await this.adapter.send({ sessionId, text });
      return { queued: false, result };
    } finally {
      this.locked = false;
      const next = this.pending.shift();
      if (next) {
        this.submit(next.sessionId, next.text).catch((error) => {
          this.adapter.emit({ type: "run_failed", sessionId: next.sessionId, message: error.message });
        });
      }
    }
  }
}
