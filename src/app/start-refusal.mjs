import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { unsentError } from "./conversation-runtime.mjs";
import { RECOVERY_PENDING } from "./process-ownership.mjs";
import { capacityMessage, restoreCapacityMessage } from "./session-limits.mjs";

/**
 * Why `SessionManager` refuses to give a conversation a Cursor process, decided before anything
 * is spawned or locked (`docs/design.md`, "Sessions"). Nothing is evicted or cancelled to make room.
 */

/** A slot is still held by a process DeskPet is stopping, or could not confirm stopped. */
export const PREVIOUS_STOPPING = "DeskPet is still stopping the previous Cursor process. Try again in a moment.";

/** The flag a refused start's error carries, so the panel can say why. */
export const Refusal = Object.freeze({ CAPACITY: "capacity", WORKSPACE: "workspace" });

/**
 * A start refused before anything is spawned. The draft is never lost.
 * @param {string} message
 * @param {string} [flag] a `Refusal`
 */
export function refuse(message, flag = Refusal.CAPACITY) {
  return Object.assign(unsentError(message), { [flag]: true });
}

/**
 * A runtime, as far as a start check reads it.
 * @typedef {{ adapter: unknown, conversation: { id: string, providerSessionId?: string | null } }} StartingRuntime
 */

/**
 * A conversation runtime, as far as `SessionManager` needs it.
 * @template A the adapter type
 * @typedef {object} ManagedRuntime
 * @property {A | null} adapter
 * @property {{ id: string, title?: string | null, providerSessionId?: string | null }} conversation
 * @property {string} [lifecycle]
 * @property {(adapter: A, options: { restoring: boolean }) => void} bindAdapter
 * @property {() => void} unbindAdapter
 */

/**
 * The manager state a start check reads.
 * @template {StartingRuntime} R
 * @typedef {object} SlotState
 * @property {boolean} closed
 * @property {boolean} recovered
 * @property {() => string | null} blockedReason
 * @property {Map<string, R>} runtimes
 * @property {number} maxLiveSessions
 * @property {(runtime: R) => boolean} stopping
 */

/**
 * Why `runtime` may not get a process now, or null. Changes nothing.
 * @template {StartingRuntime} R
 * @param {SlotState<R>} state
 * @param {R} runtime
 * @param {{ restoring: boolean, providerSessionId: string | null }} request
 * @returns {Error | null}
 */
export function startRefusal(state, runtime, { restoring, providerSessionId }) {
  if (state.closed) return new Error(SHUTTING_DOWN);
  if (runtime.adapter) return new Error("This conversation already has a Cursor process.");
  if (!state.recovered) return refuse(RECOVERY_PENDING);
  // A restore may `session/load` a session an earlier run's process still holds.
  const blocked = restoring ? state.blockedReason() : null;
  if (blocked) return refuse(blocked);
  if (state.stopping(runtime)) return refuse(PREVIOUS_STOPPING);
  const holder = state.runtimes.get(runtime.conversation.id);
  if (holder && holder !== runtime) {
    return state.stopping(holder) ? refuse(PREVIOUS_STOPPING) : new Error("This conversation already has a Cursor session.");
  }
  const held = [...state.runtimes.values()];
  if (!holder && held.length >= state.maxLiveSessions) {
    const full = restoring ? restoreCapacityMessage(state.maxLiveSessions) : capacityMessage(state.maxLiveSessions);
    return refuse(held.some((other) => state.stopping(other)) ? PREVIOUS_STOPPING : full);
  }
  const open = providerSessionId && held.some((other) => other !== runtime && other.conversation.providerSessionId === providerSessionId);
  return open ? refuse("This Cursor session is already open.") : null;
}
