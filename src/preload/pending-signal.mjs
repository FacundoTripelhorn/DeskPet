/**
 * A one-shot, data-free signal from main to a page that may not be listening yet (Issue #33):
 * main's request to focus the Quick Bubble composer. A signal that fires with no listener waits,
 * and is handed to whichever listener is subscribed when a microtask after a `subscribe` runs.
 *
 * It stays pending until it is actually delivered, so a listener that subscribes and is removed
 * again before that microtask (React's StrictMode runs effect setup, cleanup, setup in
 * development) does not lose it: the next listener gets it. Delivery is never synchronous
 * inside `subscribe`, because the subscriber is usually a React effect, where the page cannot
 * commit the resulting update synchronously. At most one signal waits; repeats collapse.
 *
 * @param {{ defer?: (callback: () => void) => void }} [options]
 */
export function createPendingSignal({ defer = (callback) => queueMicrotask(callback) } = {}) {
  let pending = false;
  const listeners = new Set();
  const flush = () => {
    if (!pending || listeners.size === 0) return;
    pending = false;
    for (const listener of [...listeners]) listener();
  };
  return {
    /** Main sent the signal. Deliver it now, or keep it for the next listener. */
    fire() {
      if (listeners.size === 0) {
        pending = true;
        return;
      }
      for (const listener of [...listeners]) listener();
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      if (pending) defer(flush);
      return () => listeners.delete(listener);
    },
    get pending() {
      return pending;
    },
  };
}
