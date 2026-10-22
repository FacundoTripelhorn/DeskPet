/**
 * One renderer subscription to the controller snapshot (Issue #35).
 *
 * A page needs the current snapshot once and every published snapshot after it. Both arrive over
 * IPC: `getSnapshot()` is a request whose response can be overtaken by a newer `onSnapshot` event,
 * so the response may be older than what the page already shows. The order here is what keeps
 * the page from going back in time:
 *
 * 1. The live listener is registered first, so no published snapshot falls in a gap before it.
 * 2. Only then is the current snapshot requested.
 * 3. The response is applied only if no live snapshot has arrived since step 1.
 *
 * Step 3 rests on two properties of the existing architecture, not on when an event arrives:
 * - Main delivers `deskpet:snapshot` events and `invoke` replies to a page in the order it sends
 *   them, so every event received before the response was sent before main read that response.
 * - The controller publishes after every change a page can see (`publish()`), and main forwards
 *   every publish. A change made after main read the response therefore reaches the page as a
 *   later event, and the live listener always applies it.
 * A received event can be older than the response it suppresses, for example main's
 * `did-finish-load` snapshot, sent before the page subscribed but delivered just after, while
 * History loads. The page then shows that event until the change that made the response newer
 * publishes, which it always does; it never ends on a snapshot older than the latest published
 * one. Dropping the response instead could leave a page showing an old state over a newer event
 * with nothing left to correct it, which is the bug this fixes. A controller change that never
 * publishes would already be invisible to every page that is open, and must be fixed there.
 *
 * Nothing is applied after the returned cleanup runs: a late response or a late event belongs to
 * an obsolete subscription (an unmounted page, or the first setup of React StrictMode's setup,
 * cleanup, setup). A failed or rejected request applies nothing and the page waits for the next
 * live snapshot, as it did before. No version numbers or extra IPC channels are needed.
 *
 * @template S
 * @param {{
 *   getSnapshot(): Promise<{ ok: boolean; snapshot?: S }>;
 *   onSnapshot(callback: (snapshot: S) => void): () => void;
 * }} source
 * @param {(snapshot: S) => void} apply
 * @returns {() => void} cleanup; safe to call more than once
 */
export function subscribeSnapshot(source, apply) {
  let active = true;
  let live = false;
  const stop = source.onSnapshot((next) => {
    if (!active || !isSnapshot(next)) return;
    live = true;
    apply(next);
  });

  let request;
  try {
    request = Promise.resolve(source.getSnapshot());
  } catch {
    request = Promise.resolve(undefined);
  }
  request.then(
    (result) => {
      if (!active || live) return;
      if (result && result.ok === true && isSnapshot(result.snapshot)) apply(result.snapshot);
    },
    () => {
      // The page keeps whatever it has and waits for the next published snapshot.
    },
  );

  return () => {
    if (!active) return;
    active = false;
    stop();
  };
}

/** The same shape check the live listener has always made. @param {unknown} value */
export function isSnapshot(value) {
  return Boolean(value) && typeof value === "object" && "phase" in /** @type {object} */ (value);
}
