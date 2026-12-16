import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { Lifecycle } from "./runtime-records.mjs";
import { PREVIOUS_STOPPING } from "./start-refusal.mjs";

/**
 * "Check again" (`docs/design.md`, "Sessions"), and what a status check may read from live
 * sessions instead of spawning.
 */

/** Who owns the status check's adapter. */
export const PROBE = "probe";

/**
 * An adapter, as far as login status needs it.
 * @typedef {{ disposed?: boolean, sessionId?: string | null, sessionReservation?: number, busy?: boolean, auth?: unknown, recheckAuth?: () => Promise<unknown> }} AuthAdapter
 */

/** @typedef {{ adapter: AuthAdapter | null, lifecycle?: string }} AuthRuntime */

/**
 * A runtime still in setup or restore reads login itself; a status check must not spawn then.
 * @param {Iterable<AuthRuntime>} runtimes
 */
export function setupInProgress(runtimes) {
  for (const runtime of runtimes) {
    if (runtime.lifecycle === Lifecycle.RESTORING) return true;
    if (runtime.adapter?.sessionReservation && !runtime.adapter.sessionId) return true;
  }
  return false;
}

/**
 * The cached login of a live session, or null when no runtime has one.
 * @param {Iterable<AuthRuntime>} runtimes
 */
export function liveAuth(runtimes) {
  for (const runtime of runtimes) {
    const adapter = runtime.adapter;
    if (adapter && !adapter.disposed && (adapter.sessionId || adapter.busy || adapter.sessionReservation)) return adapter.auth;
  }
  return null;
}

/**
 * The manager a probe runs in.
 * @template {AuthAdapter} A
 * @typedef {object} ProbeHost
 * @property {boolean} closed
 * @property {boolean} recovered
 * @property {() => Promise<void>} ensureRecovery
 * @property {(owner: typeof PROBE) => A[]} ownedBy
 * @property {(cwd: string, owner: typeof PROBE) => A} construct
 * @property {(adapter: A) => Promise<boolean>} disposeAdapter
 */

/**
 * A transient probe that only runs `initialize` and `authenticate`, is never handed to a
 * runtime, holds no slot, and is always stopped when its handshake settles. An earlier probe
 * whose stop was not confirmed is retried first, so two probe processes never run at once.
 * Resolves with the adapter's auth.
 * @template {AuthAdapter} A
 * @param {ProbeHost<A>} host
 * @param {string} cwd
 * @returns {Promise<unknown>}
 */
export async function runProbe(host, cwd) {
  // Synchronous up to the spawn once recovered, as before (no extra await).
  if (!host.recovered) await host.ensureRecovery();
  for (const stale of host.ownedBy(PROBE)) {
    if (!(await host.disposeAdapter(stale))) throw new Error(PREVIOUS_STOPPING);
  }
  if (host.closed) throw new Error(SHUTTING_DOWN);
  const adapter = host.construct(cwd, PROBE);
  try {
    return await adapter.recheckAuth?.();
  } finally {
    await host.disposeAdapter(adapter);
  }
}
