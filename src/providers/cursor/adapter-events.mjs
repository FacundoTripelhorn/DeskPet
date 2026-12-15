/**
 * The adapter's normalized event stream: a bounded buffer that listeners and async iterators
 * read. Raw ACP never leaves the adapter; `ProviderEvent` names every event type a listener can
 * get: the adapter's own, the ones `events.mjs` maps from `session/update`, and the turn queue's.
 */

export const ProviderEvent = Object.freeze({
  RUN_STARTED: "run_started",
  RUN_STALLED: "run_stalled",
  RUN_RESUMED: "run_resumed",
  RUN_COMPLETED: "run_completed",
  RUN_CANCELLED: "run_cancelled",
  RUN_FAILED: "run_failed",
  PERMISSION_REQUESTED: "permission_requested",
  PERMISSION_DECIDED: "permission_decided",
  PROVIDER_DISCONNECTED: "provider_disconnected",
  ASSISTANT_DELTA: "assistant_delta",
  TOOL_STARTED: "tool_started",
  TOOL_UPDATED: "tool_updated",
  HISTORY_REPLAY: "history_replay",
  INSTRUCTION_QUEUED: "instruction_queued",
  INSTRUCTION_DISCARDED: "instruction_discarded",
});

const MAX_BUFFERED_EVENTS = 200;

/**
 * @typedef {{ type: string, sessionId?: string, [field: string]: unknown }} AdapterEvent
 * @typedef {(event: AdapterEvent) => void} EventListener
 */

export class EventStream {
  constructor() {
    /** @type {Set<EventListener>} */
    this.listeners = new Set();
    /** @type {AdapterEvent[]} */
    this.buffer = [];
    this.start = 0;
    /** @type {Array<() => void>} */
    this.waiters = [];
    this.closed = false;
  }

  /** @param {EventListener} listener */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** @param {AdapterEvent} event */
  emit(event) {
    this.buffer.push(event);
    const overflow = this.buffer.length - MAX_BUFFERED_EVENTS;
    if (overflow > 0) {
      this.buffer.splice(0, overflow);
      this.start += overflow;
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Listener failures must not skip a permission response or a protocol write.
      }
    }
    this.wake();
  }

  wake() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter();
  }

  /** No more events: iterators finish once they have read what is buffered. */
  close() {
    this.closed = true;
    this.wake();
  }

  /** @returns {AsyncGenerator<AdapterEvent>} */
  async *iterate() {
    let cursor = this.start;
    while (!this.closed || cursor < this.start + this.buffer.length) {
      if (cursor < this.start) cursor = this.start;
      const index = cursor - this.start;
      if (index < this.buffer.length) {
        yield this.buffer[index];
        cursor += 1;
        continue;
      }
      if (this.closed) return;
      await new Promise((resolveWait) => this.waiters.push(() => resolveWait(undefined)));
    }
  }
}
